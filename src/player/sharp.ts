// "Sharper picture": Anime4K's small upscaler (anime4k-webgpu, MIT) draws each frame, twice as large, on a canvas over
// the video. The package's own render() can't be stopped, so the loop is ours. Loaded only when it is switched on.

/** Taller videos are sharp already, and doubling them is too much work for most devices. */
export const SHARP_MAX = 800;
export const canSharpen = () => 'gpu' in navigator && 'requestVideoFrameCallback' in HTMLVideoElement.prototype;

const SHADER = `
struct V { @builtin(position) p: vec4f, @location(0) uv: vec2f }
@vertex fn v(@builtin(vertex_index) i: u32) -> V {
  let c = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return V(vec4f(c.x * 2 - 1, 1 - c.y * 2, 0, 1), c);
}
@group(0) @binding(0) var s: sampler;
@group(0) @binding(1) var t: texture_2d<f32>;
@fragment fn f(i: V) -> @location(0) vec4f { return vec4f(textureSample(t, s, i.uv).rgb, 1); }`;

/**
 * Draws until the returned function is called. `onEnd` runs once if it ends by itself: this device is too slow for it
 * ('slow'), or the graphics card can't do it ('failed'). The plain video is always there underneath.
 */
export function sharpen(video: HTMLVideoElement, canvas: HTMLCanvasElement, onEnd: (why: 'slow' | 'failed') => void): () => void {
  let on = true;
  let frame = 0;
  let device: any;
  let drop: (() => void) | null = null;
  const stop = () => {
    if (!on) return;
    on = false;
    video.cancelVideoFrameCallback(frame);
    video.removeEventListener('resize', onResize);
    canvas.style.visibility = 'hidden';
    drop?.();
    device?.destroy();
  };
  const end = (why: 'slow' | 'failed') => {
    if (!on) return;
    stop();
    onEnd(why);
  };
  let build: (() => void) | null = null;
  let draw: (() => void) | null = null;
  // Another quality: its frames have another size.
  const onResize = () => {
    try {
      build?.();
    } catch {
      end('failed');
    }
  };

  const start = async () => {
    const gpu = (navigator as any).gpu;
    const [{ CNNx2M }, adapter] = await Promise.all([import('anime4k-webgpu'), gpu.requestAdapter({ powerPreference: 'high-performance' })]);
    if (!on) return;
    if (!adapter || adapter.info?.isFallbackAdapter) return end('failed');
    device = await adapter.requestDevice();
    if (!on) return device.destroy();
    void device.lost.then(() => end('failed'));
    device.onuncapturederror = () => end('failed');
    const ctx = canvas.getContext('webgpu') as any;
    const format = gpu.getPreferredCanvasFormat();
    ctx.configure({ device, format, alphaMode: 'opaque' });
    const module = device.createShaderModule({ code: SHADER });
    const show = device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'v' }, fragment: { module, entryPoint: 'f', targets: [{ format }] }, primitive: { topology: 'triangle-list' } });
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

    build = () => {
      drop?.();
      drop = draw = null;
      canvas.style.visibility = 'hidden';
      const [w, h] = [video.videoWidth, video.videoHeight];
      if (!w || !h || h > SHARP_MAX) return;
      // Every texture made for this size, to give the memory back when the size changes.
      const made: any[] = [];
      const make = device.createTexture.bind(device);
      device.createTexture = (d: any) => {
        const t = make(d);
        made.push(t);
        return t;
      };
      let input: any;
      let up: any;
      try {
        // 0x04 texture binding | 0x02 copy target | 0x10 render target
        input = device.createTexture({ size: [w, h], format: 'rgba16float', usage: 0x16 });
        up = new CNNx2M({ device, inputTexture: input });
      } finally {
        delete device.createTexture;
      }
      drop = () => made.forEach((t) => t.destroy());
      canvas.width = w * 2;
      canvas.height = h * 2;
      const group = device.createBindGroup({ layout: show.getBindGroupLayout(0), entries: [{ binding: 0, resource: sampler }, { binding: 1, resource: up.getOutputTexture().createView() }] });
      draw = () => {
        device.queue.copyExternalImageToTexture({ source: video }, { texture: input }, [w, h]);
        const enc = device.createCommandEncoder();
        up.pass(enc);
        const pass = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] });
        pass.setPipeline(show);
        pass.setBindGroup(0, group);
        pass.draw(3);
        pass.end();
        device.queue.submit([enc.finish()]);
        canvas.style.visibility = 'visible';
      };
    };
    build();
    video.addEventListener('resize', onResize);

    // The card may be a frame behind, not more: then frames are left out, and with too many of them it ends.
    let waiting = 0;
    let seen = 0;
    let missed = 0;
    const paint = () => {
      if (!on || !draw || !video.videoWidth) return;
      seen++;
      if (waiting > 1) missed++;
      else {
        waiting++;
        try {
          draw();
        } catch {
          return end('failed');
        }
        void device.queue.onSubmittedWorkDone().then(() => waiting--, () => {});
      }
      if (seen >= 120) {
        if (missed > 40) return end('slow');
        seen = missed = 0;
      }
    };
    const loop = () => {
      paint();
      if (on) frame = video.requestVideoFrameCallback(loop);
    };
    // Paused: the frame on screen now, too.
    if (video.readyState >= 2) paint();
    if (on) frame = video.requestVideoFrameCallback(loop);
  };
  start().catch(() => end('failed'));
  return stop;
}
