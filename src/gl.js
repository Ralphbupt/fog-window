// Small WebGL2 helpers: context, programs with readable errors, render targets, instance batches.

export class GLError extends Error {
  constructor(message, detail = '') {
    super(message);
    this.name = 'GLError';
    this.detail = detail;
  }
}

export function showError(title, detail = '') {
  let el = document.getElementById('gl-error');
  if (!el) {
    el = document.createElement('pre');
    el.id = 'gl-error';
    document.body.appendChild(el);
  }
  const prev = el.style.display === 'block' ? el.textContent + '\n\n────────\n\n' : '';
  el.textContent = prev + `${title}\n\n${detail}`.trim();
  el.style.display = 'block';
}

export function createContext(canvas) {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  if (!gl) {
    throw new GLError('无法创建 WebGL2 上下文 (WebGL2 not available)',
      'This piece needs WebGL2. Try a current Chrome, Safari 15+, Firefox or Edge.');
  }
  return gl;
}

// Enables float render targets. Must be called again after a context restore.
export function enableFloatTargets(gl) {
  // ?half forces the half-float-only path (what some phones have), for testing
  const forceHalf = new URLSearchParams(location.search).has('half');
  const full = forceHalf ? null : gl.getExtension('EXT_color_buffer_float');
  const half = full ? null : gl.getExtension('EXT_color_buffer_half_float');
  const linear = gl.getExtension('OES_texture_float_linear');
  gl.__float32State = !!(full && linear) && !forceHalf;
  if (!full && !half) {
    throw new GLError('此设备不支持浮点渲染目标 (no float render targets)',
      'Neither EXT_color_buffer_float nor EXT_color_buffer_half_float is available, ' +
      'so the HDR pipeline cannot run on this GPU/browser.');
  }
  return full ? 'EXT_color_buffer_float' : 'EXT_color_buffer_half_float';
}

function numberedExcerpt(src, log) {
  const lines = src.split('\n');
  const hits = new Set();
  for (const m of log.matchAll(/(?:ERROR|WARNING):\s*\d+:(\d+)/g)) hits.add(+m[1]);
  if (!hits.size) return lines.map((l, i) => `${String(i + 1).padStart(5)}  ${l}`).join('\n');
  const show = new Set();
  hits.forEach((n) => {
    for (let i = n - 5; i <= n + 2; i++) if (i >= 1 && i <= lines.length) show.add(i);
  });
  const out = [];
  let prev = 0;
  [...show].sort((a, b) => a - b).forEach((i) => {
    if (prev && i !== prev + 1) out.push('      …');
    out.push(`${hits.has(i) ? '>>' : '  '}${String(i).padStart(4)}  ${lines[i - 1]}`);
    prev = i;
  });
  return out.join('\n');
}

function compile(gl, type, src, label) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    const log = gl.getShaderInfoLog(sh) || '(empty info log)';
    throw new GLError(`Shader compile failed: ${label}`,
      `${log.trim()}\n\n--- source excerpt (>> marks reported lines) ---\n${numberedExcerpt(src, log)}`);
  }
  return sh;
}

export function createProgram(gl, name, vsSrc, fsSrc) {
  const vs = compile(gl, gl.VERTEX_SHADER, vsSrc, `${name} [vertex]`);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc, `${name} [fragment]`);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new GLError(`Shader link failed: ${name}`, gl.getProgramInfoLog(prog) || '(empty link log)');
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  const uniforms = {};
  const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) || 0;
  let unit = 0;
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(prog, i);
    const key = info.name.replace(/\[0\]$/, '');
    uniforms[key] = {
      loc: gl.getUniformLocation(prog, info.name),
      type: info.type,
      unit: info.type === gl.SAMPLER_2D ? unit++ : -1,
    };
  }
  return { name, prog, uniforms };
}

export function setUniforms(gl, P, values) {
  gl.useProgram(P.prog);
  for (const k in values) {
    const u = P.uniforms[k];
    if (!u) continue; // optimised out or unused in this program
    const v = values[k];
    switch (u.type) {
      case gl.FLOAT: gl.uniform1f(u.loc, v); break;
      case gl.FLOAT_VEC2: gl.uniform2fv(u.loc, v); break;
      case gl.FLOAT_VEC3: gl.uniform3fv(u.loc, v); break;
      case gl.FLOAT_VEC4: gl.uniform4fv(u.loc, v); break;
      case gl.FLOAT_MAT3: gl.uniformMatrix3fv(u.loc, false, v); break;
      case gl.FLOAT_MAT4: gl.uniformMatrix4fv(u.loc, false, v); break;
      case gl.INT: case gl.BOOL: gl.uniform1i(u.loc, v); break;
      case gl.SAMPLER_2D:
        gl.activeTexture(gl.TEXTURE0 + u.unit);
        gl.bindTexture(gl.TEXTURE_2D, v);
        gl.uniform1i(u.loc, u.unit);
        break;
      default:
        throw new GLError(`Unsupported uniform type for ${k} in ${P.name}`);
    }
  }
}

export function createTexture(gl, w, h, o = {}) {
  const internal = o.internal ?? gl.RGBA16F;
  const levels = o.mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1;
  const filter = o.filter ?? gl.LINEAR;
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, levels, internal, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, o.mips ? gl.LINEAR_MIPMAP_LINEAR : filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

export function createTarget(gl, w, h, o = {}, count = 1) {
  w = Math.max(1, Math.round(w));
  h = Math.max(1, Math.round(h));
  const textures = [];
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  const bufs = [];
  for (let i = 0; i < count; i++) {
    const t = createTexture(gl, w, h, o);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0);
    textures.push(t);
    bufs.push(gl.COLOR_ATTACHMENT0 + i);
  }
  gl.drawBuffers(bufs);
  const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (st !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) {
    throw new GLError('Framebuffer incomplete',
      `${o.label || 'target'} ${w}x${h}: status 0x${st.toString(16)}. ` +
      'The GPU refused this render-target format (half-float colour buffers).');
  }
  return { w, h, fbo, textures, tex: textures[0], label: o.label || '' };
}

export function deleteTarget(gl, t) {
  if (!t) return;
  gl.deleteFramebuffer(t.fbo);
  t.textures.forEach((x) => gl.deleteTexture(x));
}

// Per-instance vec4 attributes at locations 0..n-1, drawn as 6-vertex quads (gl_VertexID).
export class InstanceBatch {
  constructor(gl, vec4Count) {
    this.gl = gl;
    this.floats = vec4Count * 4;
    this.vao = gl.createVertexArray();
    this.buf = gl.createBuffer();
    this.capBytes = 0;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, 1024, gl.DYNAMIC_DRAW);
    this.capBytes = 1024;
    for (let i = 0; i < vec4Count; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, this.floats * 4, i * 16);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }
  upload(data, count) {
    const gl = this.gl;
    if (!count) return;
    const bytes = count * this.floats * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    if (bytes > this.capBytes) {
      this.capBytes = Math.max(bytes, this.capBytes * 2);
      gl.bufferData(gl.ARRAY_BUFFER, this.capBytes, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * this.floats);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }
  draw(count) {
    if (!count) return;
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
    gl.bindVertexArray(null);
  }
}
