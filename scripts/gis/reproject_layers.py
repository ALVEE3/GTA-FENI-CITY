"""Convert raw boundaries and Overpass OSM data into validated, reprojected GeoPackages (EPSG:32646).

Verifies source CRS before transforming (never silently relabels coordinates).
Handles OSM polygon/multipolygon stitching, ring winding, source ID preservation, and
normalizes road/building/water/landuse/POI attributes with explicit confidence flags.
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path
from typing import Any

import geopandas as gpd
from pyproj import CRS, Transformer
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, shape
from shapely.ops import linemerge, polygonize, unary_union

from common import load_config, resolve_repo_path, utc_now_iso, write_json

ROAD_CLASS_MAP: dict[str, tuple[str, float, str]] = {
    # osm highway tag -> (normalized class, estimated width meters, priority)
    "motorway": ("national_highway", 14.0, "major"),
    "motorway_link": ("national_highway_link", 7.0, "major"),
    "trunk": ("national_highway", 12.0, "major"),
    "trunk_link": ("national_highway_link", 6.5, "major"),
    "primary": ("regional_highway", 9.0, "major"),
    "primary_link": ("regional_highway_link", 5.5, "major"),
    "secondary": ("zila_road", 7.5, "major"),
    "secondary_link": ("zila_road_link", 5.0, "major"),
    "tertiary": ("upazila_road", 6.0, "major"),
    "tertiary_link": ("upazila_road_link", 4.5, "major"),
    "unclassified": ("union_or_local_road", 4.8, "local"),
    "residential": ("residential_street", 4.6, "local"),
    "living_street": ("residential_street", 4.0, "local"),
    "service": ("service_road", 3.5, "local"),
    "track": ("village_track", 3.0, "local"),
    "pedestrian": ("pedestrian_way", 3.5, "local"),
    "footway": ("path", 1.8, "path"),
    "path": ("path", 1.5, "path"),
    "cycleway": ("path", 2.0, "path"),
    "steps": ("path", 2.0, "path"),
}

WATERWAY_WIDTH_MAP: dict[str, float] = {
    "river": 16.0,
    "canal": 7.5,
    "stream": 4.0,
    "drain": 2.4,
    "ditch": 2.0,
}


def _parse_float(val: Any) -> float | None:
    if val is None:
        return None
    s = str(val).strip().lower().replace("m", "").replace("meters", "").replace("metres", "").strip()
    try:
        v = float(s)
        if math.isfinite(v) and v > 0:
            return v
    except ValueError:
        return None
    return None


def _parse_layer(val: Any) -> int:
    if val is None:
        return 0
    s = str(val).strip()
    if s.lstrip("-").isdigit():
        return int(s)
    f = _parse_float(s)
    return int(round(f)) if f is not None else 0


def _parse_osm_width(tags: dict[str, Any], default_width: float) -> tuple[float, str]:
    w = _parse_float(tags.get("width"))
    if w is not None and 0.8 <= w <= 60.0:
        return round(w, 2), "verified_osm_tag"
    lanes = _parse_float(tags.get("lanes"))
    if lanes is not None and 1 <= lanes <= 12:
        return round(lanes * 3.5, 2), "estimated_from_lanes"
    return default_width, "estimated_from_class"


def _parse_building_height(tags: dict[str, Any], bclass: str) -> tuple[float, int, str, str]:
    """Return (height_m, levels, height_source, confidence)."""
    h = _parse_float(tags.get("height"))
    lv = _parse_float(tags.get("building:levels"))
    if h is not None and 2.0 <= h <= 120.0:
        est_lv = int(round(lv)) if lv and 1 <= lv <= 40 else max(1, int(round(h / 3.2)))
        return round(h, 2), est_lv, "verified_osm_height", "high"
    if lv is not None and 1 <= lv <= 40:
        lvl_i = int(round(lv))
        return round(lvl_i * 3.2 + 0.6, 2), lvl_i, "estimated_from_osm_levels", "medium"
    # Deterministic class fallback marked strictly as estimated
    if bclass == "mosque":
        return 9.5, 2, "estimated_from_class", "low"
    if bclass in ("commercial", "retail", "office", "public", "civic", "hospital", "school", "college", "university", "hotel"):
        return 8.5, 2, "estimated_from_class", "low"
    if bclass in ("shed", "hut", "kiosk", "garage", "roof", "ruins"):
        return 3.4, 1, "estimated_from_class", "low"
    return 6.2, 2, "estimated_from_class", "low"


def _coords_from_geom(geom_list: list[dict[str, float]]) -> list[tuple[float, float]]:
    return [(p["lon"], p["lat"]) for p in geom_list if "lon" in p and "lat" in p]


def _is_closed(coords: list[tuple[float, float]]) -> bool:
    return len(coords) >= 4 and coords[0][0] == coords[-1][0] and coords[0][1] == coords[-1][1]


def _stitch_relation_polygon(el: dict[str, Any]) -> Polygon | MultiPolygon | None:
    members = el.get("members") or []
    outer_lines = []
    inner_lines = []
    for m in members:
        if m.get("type") != "way" or not m.get("geometry"):
            continue
        coords = _coords_from_geom(m["geometry"])
        if len(coords) < 2:
            continue
        role = m.get("role", "outer")
        if role == "inner":
            inner_lines.append(LineString(coords))
        else:
            outer_lines.append(LineString(coords))
    if not outer_lines:
        return None
    outer_polys = list(polygonize(linemerge(outer_lines)))
    if not outer_polys:
        return None
    inner_polys = list(polygonize(linemerge(inner_lines))) if inner_lines else []
    outer_union = unary_union(outer_polys).buffer(0)
    if inner_polys:
        inner_union = unary_union(inner_polys).buffer(0)
        geom = outer_union.difference(inner_union).buffer(0)
    else:
        geom = outer_union
    if geom.is_empty or geom.geom_type not in ("Polygon", "MultiPolygon"):
        return None
    return geom


def _dedupe_by_osm_key(elements: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for el in elements:
        key = f"{el.get('type')}/{el.get('id')}"
        if key in seen:
            continue
        seen.add(key)
        out.append(el)
    return out


def _safe_save_gpkg(rows: list[dict[str, Any]], path: Path, target_crs: str) -> int:
    if not rows:
        gdf = gpd.GeoDataFrame({"sourceId": []}, geometry=gpd.GeoSeries([], crs=target_crs), crs=target_crs)
    else:
        gdf = gpd.GeoDataFrame(rows, crs="EPSG:4326").to_crs(target_crs)
        # Repair invalid polygons/geometries after reprojection
        invalid = ~gdf.geometry.is_valid
        if invalid.any():
            gdf.loc[invalid, "geometry"] = gdf.loc[invalid, "geometry"].buffer(0)
        gdf = gdf[~gdf.geometry.is_empty & gdf.geometry.notna()].copy()
    path.parent.mkdir(parents=True, exist_ok=True)
    gdf.to_file(path, driver="GPKG")
    return len(gdf)


def main() -> int:
    cfg = load_config()
    raw_dir = resolve_repo_path(cfg["paths"]["rawDir"])
    inter_dir = resolve_repo_path(cfg["paths"]["intermediateDir"])
    inter_dir.mkdir(parents=True, exist_ok=True)
    target_crs = cfg["targetCrs"]

    # Verify target CRS & record projection check against BUTM 2010
    crs_target = CRS.from_user_input(target_crs)
    crs_sob = CRS.from_proj4(cfg["sobReferenceCrsProj4"])
    t_to_utm = Transformer.from_crs("EPSG:4326", crs_target, always_xy=True)
    t_to_butm = Transformer.from_crs("EPSG:4326", crs_sob, always_xy=True)
    sample_lon = cfg["verticalSlice"]["preferredSpawnAnchorWgs84"]["lon"]
    sample_lat = cfg["verticalSlice"]["preferredSpawnAnchorWgs84"]["lat"]
    e_utm, n_utm = t_to_utm.transform(sample_lon, sample_lat)
    e_butm, n_butm = t_to_butm.transform(sample_lon, sample_lat)
    print(f"Target CRS: {crs_target.to_string()} ({crs_target.name})")
    print(f"  Anchor WGS84 ({sample_lat}, {sample_lon})")
    print(f"  -> UTM 46N (EPSG:32646): E={e_utm:.3f}, N={n_utm:.3f}")
    print(f"  -> BUTM 2010 (SoB ref):  E={e_butm:.3f}, N={n_butm:.3f}")

    # 1. Boundaries (HDX COD-AB ADM3 + geoBoundaries ADM4 + Nominatim cross-check)
    hdx_file = (sorted((raw_dir / "hdx_cod_ab").glob("*admin3*.geojson")) + sorted((raw_dir / "hdx_cod_ab").glob("*adm3*.geojson")))[0]
    hdx = gpd.read_file(hdx_file)
    if hdx.crs is None:
        raise RuntimeError("HDX ADM3 GeoJSON has no CRS")
    adm3_col = next(c for c in hdx.columns if c.lower() in ("adm3_name", "adm3_en", "shape_name"))
    adm2_col = next((c for c in hdx.columns if c.lower() in ("adm2_name", "adm2_en")), None)
    mask = hdx[adm3_col].astype(str).str.lower().str.contains("feni sadar", na=False)
    if adm2_col:
        mask = mask & hdx[adm2_col].astype(str).str.lower().str.contains("feni", na=False)
    upazila_gdf = hdx[mask].to_crs(target_crs).copy()
    upazila_gdf["geometry"] = upazila_gdf.geometry.buffer(0)
    upazila_gdf["source"] = "hdx_cod_ab"
    upazila_gdf["sourceId"] = upazila_gdf.get("adm3_pcode", upazila_gdf.get("ADM3_PCODE", "BGD_FENI_SADAR")).astype(str)
    upazila_gdf["name"] = upazila_gdf[adm3_col].astype(str)
    upazila_gdf[["source", "sourceId", "name", "geometry"]].to_file(inter_dir / "boundary_upazila.gpkg", driver="GPKG")
    upazila_poly = upazila_gdf.geometry.union_all()

    gb4 = gpd.read_file(raw_dir / "geoBoundaries-BGD-ADM4.geojson").to_crs(target_crs)
    gb4["geometry"] = gb4.geometry.buffer(0)
    unions_gdf = gb4[gb4.geometry.representative_point().within(upazila_poly)].copy()
    unions_gdf["source"] = "geoboundaries_adm4_bbs_ocha"
    unions_gdf["sourceId"] = unions_gdf["shapeID"].astype(str)
    unions_gdf["name"] = unions_gdf["shapeName"].astype(str)
    unions_gdf[["source", "sourceId", "name", "geometry"]].to_file(inter_dir / "boundary_unions.gpkg", driver="GPKG")

    nom_path = raw_dir / "osm_nominatim_feni_sadar.json"
    if nom_path.exists():
        nom_list = json.load(nom_path.open("r", encoding="utf-8"))
        if nom_list and "geojson" in nom_list[0]:
            nom_gdf = gpd.GeoDataFrame(
                [{"source": "osm_nominatim", "sourceId": str(nom_list[0].get("osm_id")), "name": str(nom_list[0].get("name") or "Feni Sadar")}],
                geometry=[shape(nom_list[0]["geojson"])],
                crs="EPSG:4326",
            ).to_crs(target_crs)
            nom_gdf["geometry"] = nom_gdf.geometry.buffer(0)
            nom_gdf.to_file(inter_dir / "boundary_osm_crosscheck.gpkg", driver="GPKG")

    # 2. Parse & deduplicate OSM elements from all available Overpass files (including extra relations/infra)
    raw_elements: list[dict[str, Any]] = []
    for fname in ("osm_upazila_network.json", "osm_town_centre_detail.json", "osm_full_upazila_detail.json", "osm_extra_features.json"):
        p = raw_dir / "osm" / fname
        if p.exists():
            with p.open("r", encoding="utf-8") as f:
                raw_elements.extend(json.load(f).get("elements", []))
    elements = _dedupe_by_osm_key(raw_elements)
    print(f"Deduplicated OSM elements: {len(elements):,} (from {len(raw_elements):,} raw)")

    roads: list[dict[str, Any]] = []
    rails: list[dict[str, Any]] = []
    water_polys: list[dict[str, Any]] = []
    waterways: list[dict[str, Any]] = []
    buildings: list[dict[str, Any]] = []
    landuse: list[dict[str, Any]] = []
    trees: list[dict[str, Any]] = []
    barriers: list[dict[str, Any]] = []
    lamps: list[dict[str, Any]] = []
    pois: list[dict[str, Any]] = []
    places: list[dict[str, Any]] = []
    power_towers: list[dict[str, Any]] = []
    chimneys: list[dict[str, Any]] = []
    rail_platforms: list[dict[str, Any]] = []
    level_crossings: list[dict[str, Any]] = []
    bus_stops: list[dict[str, Any]] = []
    historic_sites: list[dict[str, Any]] = []

    for el in elements:
        etype = el.get("type")
        eid = f"osm:{etype}/{el.get('id')}"
        tags = el.get("tags") or {}
        timestamp = el.get("timestamp")

        if etype == "node":
            lon, lat = el.get("lon"), el.get("lat")
            if lon is None or lat is None:
                continue
            pt = Point(lon, lat)
            if tags.get("natural") == "tree":
                trees.append({"source": "osm", "sourceId": eid, "kind": "tree", "confidence": "high", "geometry": pt})
            elif tags.get("highway") == "street_lamp":
                lamps.append({"source": "osm", "sourceId": eid, "geometry": pt})
            elif tags.get("power") == "tower":
                power_towers.append({"source": "osm", "sourceId": eid, "kind": "tower", "geometry": pt})
            elif tags.get("man_made") == "chimney":
                chimneys.append({"source": "osm", "sourceId": eid, "name": tags.get("name"), "geometry": pt})
            elif tags.get("railway") == "level_crossing":
                level_crossings.append({"source": "osm", "sourceId": eid, "geometry": pt})
            elif tags.get("highway") == "bus_stop" or tags.get("amenity") == "bus_station":
                bus_stops.append({"source": "osm", "sourceId": eid, "name": tags.get("name"), "kind": str(tags.get("amenity") or "bus_stop"), "geometry": pt})
            if tags.get("historic"):
                historic_sites.append({"source": "osm", "sourceId": eid, "kind": str(tags["historic"]), "name": tags.get("name"), "geometry": pt})
            if tags.get("place"):
                places.append({
                    "source": "osm",
                    "sourceId": eid,
                    "placeType": str(tags["place"]),
                    "name": tags.get("name"),
                    "nameBn": tags.get("name:bn"),
                    "geometry": pt,
                })
            # POIs (named amenities, tourism, historic, stations, civic)
            poi_cat = (
                tags.get("amenity")
                or tags.get("tourism")
                or tags.get("historic")
                or (f"railway_{tags['railway']}" if tags.get("railway") == "station" else None)
                or tags.get("office")
                or (tags.get("shop") if tags.get("name") else None)
            )
            if poi_cat and tags.get("name"):
                pois.append({
                    "source": "osm",
                    "sourceId": eid,
                    "category": str(poi_cat),
                    "name": str(tags["name"]),
                    "nameBn": tags.get("name:bn"),
                    "osmTimestamp": timestamp,
                    "confidence": "verified_osm_node",
                    "geometry": pt,
                })
            continue

        if etype == "relation":
            if tags.get("natural") == "water" or tags.get("water") or tags.get("waterway") == "riverbank":
                geom = _stitch_relation_polygon(el)
                if geom is not None:
                    raw_wt = str(tags.get("water") or tags.get("waterway") or "water")
                    if len(raw_wt) > 24 or "_" in raw_wt:
                        raw_wt = "pond"
                    water_polys.append({
                        "source": "osm",
                        "sourceId": eid,
                        "waterType": raw_wt,
                        "name": tags.get("name"),
                        "nameBn": tags.get("name:bn"),
                        "geometry": geom,
                    })
            elif tags.get("landuse") in ("farmland", "forest", "orchard", "grass", "meadow", "wetland", "cemetery", "education", "aquaculture") or tags.get("natural") in ("wood", "scrub", "grassland", "wetland", "sand") or tags.get("leisure") in ("park", "pitch", "stadium", "garden", "playground"):
                geom = _stitch_relation_polygon(el)
                if geom is not None:
                    kind = str(tags.get("leisure") or tags.get("natural") or tags.get("landuse"))
                    if kind == "aquaculture":
                        water_polys.append({"source": "osm", "sourceId": eid, "waterType": "fishpond", "name": tags.get("name"), "nameBn": tags.get("name:bn"), "geometry": geom})
                    else:
                        landuse.append({"source": "osm", "sourceId": eid, "landuseClass": kind, "name": tags.get("name"), "geometry": geom})
            elif tags.get("building"):
                geom = _stitch_relation_polygon(el)
                if geom is not None:
                    bclass = str(tags.get("building") or "yes")
                    if tags.get("amenity") == "place_of_worship" or "mosque" in str(tags.get("name", "")).lower():
                        bclass = "mosque"
                    h_m, lv, h_src, conf = _parse_building_height(tags, bclass)
                    buildings.append({
                        "source": "osm",
                        "sourceId": eid,
                        "buildingClass": bclass,
                        "name": tags.get("name"),
                        "nameBn": tags.get("name:bn"),
                        "heightM": h_m,
                        "levels": lv,
                        "heightSource": h_src,
                        "confidence": conf,
                        "roofShape": tags.get("roof:shape"),
                        "isPart": False,
                        "geometry": geom,
                    })
            continue

        if etype == "way":
            geom_list = el.get("geometry")
            if not geom_list or len(geom_list) < 2:
                continue
            coords = _coords_from_geom(geom_list)
            if len(coords) < 2:
                continue
            closed = _is_closed(coords)

            if tags.get("highway") and tags["highway"] in ROAD_CLASS_MAP:
                norm_cls, est_w, prio = ROAD_CLASS_MAP[tags["highway"]]
                width_m, width_src = _parse_osm_width(tags, est_w)
                is_bridge = tags.get("bridge") in ("yes", "viaduct", "boardwalk")
                is_tunnel = tags.get("tunnel") in ("yes", "culvert", "building_passage")
                # Mohipal 6-lane flyover published total deck width is 24.62 m (twin carriageways -> ~11.8 m each)
                if eid in ("osm:way/1110572038", "osm:way/1110572039"):
                    width_m = 11.8
                    width_src = "verified_published_spec_mohipal_6lane"
                roads.append({
                    "source": "osm",
                    "sourceId": eid,
                    "osmHighway": str(tags["highway"]),
                    "roadClass": norm_cls,
                    "priority": prio,
                    "name": tags.get("name"),
                    "nameBn": tags.get("name:bn"),
                    "ref": tags.get("ref"),
                    "widthM": width_m,
                    "widthSource": width_src,
                    "surface": tags.get("surface"),
                    "access": tags.get("access"),
                    "oneway": tags.get("oneway"),
                    "bridge": is_bridge,
                    "tunnel": is_tunnel,
                    "layer": _parse_layer(tags.get("layer")),
                    "osmTimestamp": timestamp,
                    "confidence": "verified_osm_centerline",
                    "geometry": LineString(coords),
                })

            if tags.get("railway") in ("rail", "narrow_gauge", "light_rail"):
                rails.append({
                    "source": "osm",
                    "sourceId": eid,
                    "railType": str(tags["railway"]),
                    "name": tags.get("name"),
                    "bridge": tags.get("bridge") == "yes",
                    "layer": _parse_layer(tags.get("layer")),
                    "geometry": LineString(coords),
                })

            if tags.get("railway") == "platform":
                pgeom = Polygon(coords) if closed and len(coords) >= 4 else LineString(coords)
                if not pgeom.is_valid:
                    pgeom = pgeom.buffer(0)
                if not pgeom.is_empty:
                    rail_platforms.append({"source": "osm", "sourceId": eid, "name": tags.get("name"), "geometry": pgeom})
            if tags.get("man_made") == "chimney":
                c = Polygon(coords).representative_point() if closed else LineString(coords).representative_point()
                chimneys.append({"source": "osm", "sourceId": eid, "name": tags.get("name"), "geometry": c})
            if tags.get("historic") and closed:
                c = Polygon(coords).representative_point()
                historic_sites.append({"source": "osm", "sourceId": eid, "kind": str(tags["historic"]), "name": tags.get("name"), "geometry": c})

            if closed and (
                tags.get("natural") == "water"
                or tags.get("water")
                or tags.get("waterway") == "riverbank"
                or tags.get("landuse") in ("reservoir", "pond", "basin", "aquaculture")
                or tags.get("leisure") == "swimming_pool"
            ):
                poly = Polygon(coords)
                if not poly.is_valid:
                    poly = poly.buffer(0)
                if not poly.is_empty and poly.geom_type in ("Polygon", "MultiPolygon"):
                    raw_wt = str(tags.get("water") or tags.get("landuse") or tags.get("waterway") or ("pool" if tags.get("leisure") == "swimming_pool" else "water"))
                    if raw_wt == "aquaculture":
                        raw_wt = "fishpond"
                    if len(raw_wt) > 24 or "_" in raw_wt:
                        raw_wt = "pond"
                    water_polys.append({
                        "source": "osm",
                        "sourceId": eid,
                        "waterType": raw_wt,
                        "name": tags.get("name"),
                        "nameBn": tags.get("name:bn"),
                        "geometry": poly,
                    })
            elif tags.get("waterway") in WATERWAY_WIDTH_MAP:
                waterways.append({
                    "source": "osm",
                    "sourceId": eid,
                    "waterwayType": str(tags["waterway"]),
                    "name": tags.get("name"),
                    "widthM": _parse_osm_width(tags, WATERWAY_WIDTH_MAP[tags["waterway"]])[0],
                    "geometry": LineString(coords),
                })

            if closed and (tags.get("building") or tags.get("building:part")):
                is_part = bool(tags.get("building:part")) and not bool(tags.get("building"))
                bclass = str(tags.get("building") or tags.get("building:part") or "yes")
                nm_l = str(tags.get("name", "")).lower()
                # Normalize real-world classes from OSM tags & Bengali/English names
                if tags.get("historic") == "monument" or any(k in nm_l for k in ("শহীদ মিনার", "shaheed minar", "shahid minar", "sritisthombho", "smritistambha")):
                    bclass = "monument"
                elif tags.get("amenity") == "place_of_worship" or any(k in nm_l for k in ("mosque", "masjid", "মসজিদ", "ঈদগাহ", "eidgah")):
                    bclass = "temple" if (tags.get("religion") == "hindu" or any(k in nm_l for k in ("temple", "mandir", "mondir", "মন্দির"))) else "mosque"
                elif bclass == "industrial" or any(k in nm_l for k in ("bricks", "brick", "ইট", "ব্রিকস")):
                    if tags.get("man_made") == "works" or any(k in nm_l for k in ("bricks", "brick", "ইট", "ব্রিকস")):
                        bclass = "brick_kiln"
                elif "shopping" in bclass.lower() or "complex" in bclass.lower():
                    bclass = "commercial"
                elif bclass == "yes":
                    if any(k in nm_l for k in ("hospital", "হাসপাতাল", "clinic", "diabetic")):
                        bclass = "hospital"
                    elif any(k in nm_l for k in ("college", "কলেজ")):
                        bclass = "college"
                    elif any(k in nm_l for k in ("school", "স্কুল", "madrasha", "madrasa", "মাদ্রাসা")):
                        bclass = "school"
                    elif any(k in nm_l for k in ("market", "bazar", "bazaar", "বাজার", "mall", "center", "centre", "complex", "bank", "hotel")):
                        bclass = "commercial"
                    elif any(k in nm_l for k in ("deputy commissioner", "judge court", "lged", "badc", "police", "prison", "pouro", "pourosova", "paurashava", "circuit house", "post office", "registry")):
                        bclass = "civic"
                poly = Polygon(coords)
                if not poly.is_valid:
                    poly = poly.buffer(0)
                if not poly.is_empty and poly.geom_type in ("Polygon", "MultiPolygon"):
                    h_m, lv, h_src, conf = _parse_building_height(tags, bclass)
                    if bclass == "brick_kiln" and h_src == "estimated_from_class":
                        h_m, lv = 4.2, 1
                    elif bclass == "monument" and h_src == "estimated_from_class":
                        h_m, lv = 11.0, 1
                    elif bclass == "yes" and "tower" in nm_l and h_src == "estimated_from_class":
                        bclass = "commercial"
                        h_m, lv = 22.0, 6
                    buildings.append({
                        "source": "osm",
                        "sourceId": eid,
                        "buildingClass": bclass,
                        "name": tags.get("name"),
                        "nameBn": tags.get("name:bn"),
                        "heightM": h_m,
                        "levels": lv,
                        "heightSource": h_src,
                        "confidence": conf,
                        "roofShape": tags.get("roof:shape"),
                        "isPart": is_part,
                        "geometry": poly,
                    })
                    if tags.get("name") and (tags.get("amenity") or tags.get("tourism") or tags.get("historic") or tags.get("leisure")):
                        c = poly.representative_point()
                        pois.append({
                            "source": "osm",
                            "sourceId": eid,
                            "category": str(tags.get("amenity") or tags.get("tourism") or tags.get("historic") or tags.get("leisure")),
                            "name": str(tags["name"]),
                            "nameBn": tags.get("name:bn"),
                            "osmTimestamp": timestamp,
                            "confidence": "verified_osm_polygon_centroid",
                            "geometry": c,
                        })

            if closed and (
                tags.get("landuse") in ("farmland", "residential", "commercial", "industrial", "forest", "orchard", "grass", "meadow", "wetland", "education", "cemetery", "farmyard", "religious", "recreation_ground", "village_green", "allotments", "retail", "military", "construction")
                or tags.get("leisure") in ("park", "pitch", "stadium", "garden", "playground", "recreation_ground", "track")
                or tags.get("natural") in ("wood", "scrub", "grassland", "wetland", "sand")
                or tags.get("amenity") == "grave_yard"
            ):
                kind = str(tags.get("leisure") or tags.get("natural") or tags.get("landuse") or tags.get("amenity"))
                poly = Polygon(coords)
                if not poly.is_valid:
                    poly = poly.buffer(0)
                if not poly.is_empty and poly.geom_type in ("Polygon", "MultiPolygon"):
                    landuse.append({
                        "source": "osm",
                        "sourceId": eid,
                        "landuseClass": kind,
                        "name": tags.get("name"),
                        "geometry": poly,
                    })

            if tags.get("natural") == "tree_row":
                line = LineString(coords)
                length_deg = line.length
                # Approximate spacing ~12 m in degrees (~0.00011 deg)
                steps = max(2, int(length_deg / 0.00011))
                for i in range(steps + 1):
                    pt = line.interpolate(i / steps, normalized=True)
                    trees.append({"source": "osm", "sourceId": f"{eid}#{i}", "kind": "tree_row", "confidence": "medium", "geometry": pt})

            if tags.get("barrier") in ("wall", "fence", "hedge"):
                barriers.append({"source": "osm", "sourceId": eid, "barrierType": str(tags["barrier"]), "geometry": LineString(coords)})

    counts = {
        "roads": _safe_save_gpkg(roads, inter_dir / "roads_utm.gpkg", target_crs),
        "rails": _safe_save_gpkg(rails, inter_dir / "rails_utm.gpkg", target_crs),
        "water_polys": _safe_save_gpkg(water_polys, inter_dir / "water_polys_utm.gpkg", target_crs),
        "waterways": _safe_save_gpkg(waterways, inter_dir / "waterways_utm.gpkg", target_crs),
        "buildings": _safe_save_gpkg(buildings, inter_dir / "buildings_utm.gpkg", target_crs),
        "landuse": _safe_save_gpkg(landuse, inter_dir / "landuse_utm.gpkg", target_crs),
        "trees": _safe_save_gpkg(trees, inter_dir / "trees_utm.gpkg", target_crs),
        "barriers": _safe_save_gpkg(barriers, inter_dir / "barriers_utm.gpkg", target_crs),
        "lamps": _safe_save_gpkg(lamps, inter_dir / "lamps_utm.gpkg", target_crs),
        "pois": _safe_save_gpkg(pois, inter_dir / "pois_utm.gpkg", target_crs),
        "places": _safe_save_gpkg(places, inter_dir / "places_utm.gpkg", target_crs),
        "power_towers": _safe_save_gpkg(power_towers, inter_dir / "power_towers_utm.gpkg", target_crs),
        "chimneys": _safe_save_gpkg(chimneys, inter_dir / "chimneys_utm.gpkg", target_crs),
        "rail_platforms": _safe_save_gpkg(rail_platforms, inter_dir / "rail_platforms_utm.gpkg", target_crs),
        "level_crossings": _safe_save_gpkg(level_crossings, inter_dir / "level_crossings_utm.gpkg", target_crs),
        "bus_stops": _safe_save_gpkg(bus_stops, inter_dir / "bus_stops_utm.gpkg", target_crs),
        "historic_sites": _safe_save_gpkg(historic_sites, inter_dir / "historic_sites_utm.gpkg", target_crs),
    }

    # Cross-promote mosque buildings tagged generically as yes/house/residential when a mosque POI sits within 20 m (UTM metres)
    b_path = inter_dir / "buildings_utm.gpkg"
    p_path = inter_dir / "pois_utm.gpkg"
    if b_path.exists() and p_path.exists():
        b_gdf = gpd.read_file(b_path)
        p_gdf = gpd.read_file(p_path)
        mosque_pois = p_gdf[
            (p_gdf["category"] == "place_of_worship")
            & p_gdf["name"].astype(str).str.lower().apply(
                lambda s: any(k in s for k in ("mosque", "masjid", "mosjid", "মসজিদ"))
            )
        ]
        if not b_gdf.empty and not mosque_pois.empty:
            sidx = b_gdf.sindex
            promoted = 0
            for mpt in mosque_pois.geometry:
                cands = list(sidx.intersection(mpt.buffer(20.0).bounds))
                if not cands:
                    continue
                dists = b_gdf.iloc[cands].geometry.distance(mpt)
                best_pos = int(dists.argmin())
                if float(dists.iloc[best_pos]) <= 20.0:
                    idx_label = b_gdf.index[cands[best_pos]]
                    if str(b_gdf.at[idx_label, "buildingClass"]) in ("yes", "house", "residential"):
                        b_gdf.at[idx_label, "buildingClass"] = "mosque"
                        promoted += 1
            if promoted:
                b_gdf.to_file(b_path, driver="GPKG")
                print(f"Promoted {promoted} mosque building footprints matched to verified mosque POIs.")

    summary = {
        "generatedAt": utc_now_iso(),
        "targetCrs": target_crs,
        "sobReferenceCrs": cfg["sobReferenceCrsName"],
        "anchorTransformCheck": {
            "wgs84": [sample_lat, sample_lon],
            "utm46n": [round(e_utm, 3), round(n_utm, 3)],
            "butm2010": [round(e_butm, 3), round(n_butm, 3)],
        },
        "featureCounts": counts,
    }
    write_json(inter_dir / "reproject_summary.json", summary)
    print(f"Reprojected feature counts: {counts}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
