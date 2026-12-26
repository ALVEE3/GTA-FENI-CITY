import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import { Engine } from '@babylonjs/core/Engines/engine';
import '@babylonjs/core/Engines/Extensions/engine.multiRender';
import { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine';
import '@babylonjs/core/Engines/WebGPU/Extensions/engine.multiRender';

export type RendererBackend = 'webgpu' | 'webgl2' | 'webgl';

export interface RendererResult {
  engine: AbstractEngine;
  backend: RendererBackend;
  description: string;
}

/**
 * Initializes Babylon.js preferring WebGPU when supported and stable,
 * falling back cleanly to WebGL 2. Pass `?renderer=webgl` in the URL
 * to explicitly test the WebGL 2 fallback path.
 */
export async function createGameRenderer(canvas: HTMLCanvasElement): Promise<RendererResult> {
  const params = new URLSearchParams(window.location.search);
  const forceWebGL = params.get('renderer')?.toLowerCase() === 'webgl';

  if (!forceWebGL && typeof navigator !== 'undefined' && 'gpu' in navigator) {
    try {
      const supported = await WebGPUEngine.IsSupportedAsync;
      if (supported) {
        const webgpu = new WebGPUEngine(canvas, {
          antialias: true,
          powerPreference: 'high-performance',
          adaptToDeviceRatio: true,
        });
        await webgpu.initAsync();
        return {
          engine: webgpu,
          backend: 'webgpu',
          description: 'WebGPU (hardware accelerated)',
        };
      }
    } catch (err) {
      console.warn('[Renderer] WebGPU initialization failed, falling back to WebGL 2:', err);
    }
  }

  try {
    const engine = new Engine(canvas, true, {
      preserveDrawingBuffer: false,
      stencil: true,
      antialias: true,
      powerPreference: 'high-performance',
      adaptToDeviceRatio: true,
    });
    const isWebGL2 = engine.webGLVersion >= 2;
    return {
      engine,
      backend: isWebGL2 ? 'webgl2' : 'webgl',
      description: isWebGL2
        ? forceWebGL
          ? 'WebGL 2 (forced via ?renderer=webgl)'
          : 'WebGL 2 (fallback)'
        : 'WebGL 1 (legacy fallback)',
    };
  } catch (err) {
    throw new Error(
      `Neither WebGPU nor WebGL is available in this browser. Enable hardware acceleration or use a modern desktop browser (Chrome, Edge, Firefox). Details: ${(err as Error).message}`
    );
  }
}
