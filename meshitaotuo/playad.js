/* eslint-disable */
/**
 * playad.js —— 宝箱广告（Unity 微信小游戏版）
 *
 * 仿照 wx46685377dc03592b 项目：
 *   - vm.js 的 canShowAd()：固定场景值白名单判断 + 激励视频广告
 *   - playad.js 的宝箱面板：进入游戏弹宝箱 → 狂点蓄力 → 进度满后播放广告
 *
 * 渲染方案：弹宝箱时暂停 Unity 主循环（Browser.mainLoop.pause()，
 * 游戏逻辑+渲染一起冻结、画布保留最后一帧），随后用 WebGL 把面板直接画到
 * 主画布的默认帧缓冲上——此时没有任何东西会每帧 clear 它，画面稳定不闪；
 * 广告关闭后清掉面板并 resume() 恢复游戏。
 * 触摸也天然被隔离：Unity 暂停期间游戏收不到帧、不会响应点击。
 */

const CFG = {
    // 本项目（wxdcd6b67bcf581869）流量主后台申请的激励视频广告位ID
    adUnitId: 'adunit-2555622e9bd33baa',

    img: {
        bg: 'img/adimg/tile_001.png',      // 面板底图
        chest: 'img/adimg/tile_004.png',   // 宝箱
        glow: 'img/adimg/gqx.png',         // 光晕
        button: 'img/adimg/tile_006.png',  // 按钮
        barBg: 'img/adimg/tile_011.png',   // 进度条底
        barFill: 'img/adimg/tile_012.png', // 进度条填充
    },
    title: '狂点打开宝箱',
    showDelayMs: 6000,     // 进入游戏后多久弹出宝箱
    readyTimeoutMs: 20000, // GL 一直不可用时的兜底
    max: 100,              // 进度上限
    clickAdd: 9,           // 每次点击增加的进度
    decayPerSecond: 25,    // 进度每秒衰减
    completeHideMs: 800,   // 广告播完后多久关闭面板
    maskAlpha: 0.72,       // 全屏遮罩透明度
};

const S = {
    inited: false,
    pendingShow: false,
    visible: false,
    prepared: false,
    preparePromise: null,
    completed: false,
    adShowing: false,
    paused: false,          // 是否已暂停 Unity 主循环
    progress: 0,
    firstClickAt: 0,
    lastTapAt: 0,
    lastTickAt: 0,
    timer: null,
    raf: null,
    dpr: 2,
    w: 0,
    h: 0,
    layoutSc: 1,
    titleTop: 0,
    gl: null,
    prog: null,
    quad: null,
    loc: {},
    tex: { bg: null, chest: null, glow: null, button: null, barBg: null, barFill: null, mask: null, title: null },
    rect: null,
    ad: null,
};

const UV_FULL = [0, 0, 1, 1];

// ==================== 对应 vm.js 的部分 ====================

// vm.js 中 canShowAd 的固定场景值白名单
const SCENE_WHITE_LIST = [
    1045, 1046, 1067, 1011, 1095, 1079,
    1189, 1200, 1201, 1215, 1079, 1206, 1184, 1272, 1233,
    1228, 1230, 1232, 1238, 1274, 1295,
    // 1001, 1089, // 测试scene
];

// vm.js 的版本号对比工具
function compareVersion(v1, v2) {
    v1 = v1.split('.');
    v2 = v2.split('.');
    const len = Math.max(v1.length, v2.length);
    while (v1.length < len) v1.push('0');
    while (v2.length < len) v2.push('0');
    for (let i = 0; i < len; i++) {
        const num1 = parseInt(v1[i], 10);
        const num2 = parseInt(v2[i], 10);
        if (num1 > num2) return 1;
        if (num1 < num2) return -1;
    }
    return 0;
}

function isDevtools() {
    return true;
    try {
        const d = wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync();
        return d.platform === 'devtools';
    }
    catch (e) {
        return false;
    }
}

// vm.js 中的 canShowAd：固定场景值判断
export function canShowAd() {
    // 开发者工具强制开启，方便本地测试（对应 vm.js 里注释掉的测试 scene）
    if (isDevtools()) return true;
    try {
        const launchOptions = wx.getLaunchOptionsSync();
        const scene = launchOptions.scene;
        console.log('[chest-ad] 当前scene', scene);
        return SCENE_WHITE_LIST.indexOf(scene) !== -1;
    }
    catch (e) {
        console.error('[chest-ad] canShowAd error', e);
        return false;
    }
}

// ==================== 游戏底部 banner 广告：宝箱期间隐藏、关闭后恢复 ====================

const GAME_BANNERS = [];
let bannerHookInstalled = false;

// 在 wx.createBannerAd 入口接管：游戏（C# 通过 SDK）创建的 banner 都会被记下来，
// 并拦截 show()——宝箱面板显示期间禁止 banner 显示（防止游戏异步/每帧 show 覆盖 hide）
function installBannerHook() {
    if (bannerHookInstalled) return;
    bannerHookInstalled = true;
    try {
        if (typeof wx === 'undefined' || typeof wx.createBannerAd !== 'function') return;
        const real = wx.createBannerAd;
        wx.createBannerAd = function () {
            const ad = real.apply(wx, arguments);
            try {
                if (ad) {
                    GAME_BANNERS.push(ad);
                    const origShow = ad.show && ad.show.bind(ad);
                    if (origShow) {
                        ad.show = function () {
                            if (S.visible && !S.completed) {
                                try { ad.hide(); }
                                catch (e) { }
                                return Promise.resolve();
                            }
                            return origShow.apply(null, arguments);
                        };
                    }
                }
            }
            catch (e) { }
            return ad;
        };
        console.log(`[chest-ad][${Date.now()}] 已接管 wx.createBannerAd（宝箱期间隐藏底部banner）`);
    }
    catch (e) {
        console.error('[chest-ad] banner 接管失败', e);
    }
}

function hideGameBanners() {
    GAME_BANNERS.forEach((ad) => {
        try { ad.hide(); }
        catch (e) { }
    });
    // 游戏侧可能有异步 show 在 hide 之后才落地，面板期间定时补隐藏
    [300, 800, 1500].forEach((d) => {
        setTimeout(() => {
            if (S.visible && !S.completed) {
                GAME_BANNERS.forEach((ad) => {
                    try { ad.hide(); }
                    catch (e) { }
                });
            }
        }, d);
    });
}

function showGameBanners() {
    GAME_BANNERS.forEach((ad) => {
        try { ad.show(); }
        catch (e) { }
    });
}

// ==================== 暂停 / 恢复 Unity 渲染 ====================

function getMainLoop() {
    try {
        const Browser = GameGlobal.unityNamespace && GameGlobal.unityNamespace.Browser;
        return (Browser && Browser.mainLoop) || null;
    }
    catch (e) {
        return null;
    }
}

// 调试标记文件（也方便真机排查），不需要时删除 writeMarker 相关调用即可
function writeMarker(name, content) {
    try {
        const fs = wx.getFileSystemManager();
        fs.writeFileSync(`${wx.env.USER_DATA_PATH}/${name}`, String(content), 'utf8');
    }
    catch (e) { }
}

function pauseUnity() {
    try {
        const ml = getMainLoop();
        if (!ml || typeof ml.pause !== 'function') return false;
        ml.pause();
        S.paused = true;
        console.log(`[chest-ad][${Date.now()}] 已暂停 Unity 渲染`);
        return true;
    }
    catch (e) {
        console.error('[chest-ad] 暂停 Unity 失败', e);
        return false;
    }
}

function resumeUnity() {
    try {
        const ml = getMainLoop();
        if (!ml || typeof ml.resume !== 'function') return false;
        ml.resume();
        S.paused = false;
        console.log(`[chest-ad][${Date.now()}] 已恢复 Unity 渲染`);
        return true;
    }
    catch (e) {
        console.error('[chest-ad] 恢复 Unity 失败', e);
        return false;
    }
}

// ==================== WebGL 面板渲染（暂停 Unity 后画在默认帧缓冲上） ====================

function getModule() {
    try {
        const mgr = GameGlobal && GameGlobal.manager;
        const inst = mgr && mgr.gameInstance;
        return (inst && inst.Module) || null;
    }
    catch (e) {
        return null;
    }
}

function getGL() {
    try {
        const mod = getModule();
        const GL = mod && mod.GL;
        const g = GL && GL.currentContext && GL.currentContext.GLctx;
        if (g) return g;
    }
    catch (e) { }
    try {
        const cv = GameGlobal.canvas;
        return cv.getContext('webgl') || cv.getContext('webgl2');
    }
    catch (e) {
        return null;
    }
}

function compileShader(g, type, src) {
    const sh = g.createShader(type);
    g.shaderSource(sh, src);
    g.compileShader(sh);
    if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) {
        console.error('[chest-ad] shader编译失败', g.getShaderInfoLog(sh));
        return null;
    }
    return sh;
}

function initProgram(g) {
    const vs = 'attribute vec2 aPos;attribute vec2 aUV;' +
        'uniform vec2 uScreen;uniform vec4 uRect;uniform vec4 uUV;uniform float uRot;' +
        'varying vec2 vUV;' +
        'void main(){' +
        'vec2 p=aPos-0.5;' +
        'float cs=cos(uRot);float sn=sin(uRot);' +
        'vec2 rp=vec2(p.x*cs-p.y*sn,p.x*sn+p.y*cs);' +
        'vec2 pos=uRect.xy+uRect.zw*0.5+rp*uRect.zw;' +
        'vec2 clip=vec2(pos.x/uScreen.x*2.0-1.0,1.0-pos.y/uScreen.y*2.0);' +
        'gl_Position=vec4(clip,0.0,1.0);' +
        'vUV=mix(uUV.xy,uUV.zw,aUV);}';
    const fs = 'precision mediump float;' +
        'varying vec2 vUV;' +
        'uniform sampler2D uTex;uniform float uAlpha;uniform float uAdd;' +
        'void main(){' +
        'vec4 c=texture2D(uTex,vUV);' +
        // 叠加模式必须乘 alpha：gqx.png 的透明区域 RGB 是纯红(255,0,0)，
        // 不乘 alpha 直接叠加会把透明红光也加到画面上
        'vec3 rgb=c.rgb*(uAdd>0.5?c.a:1.0)*uAlpha;' +
        'gl_FragColor=vec4(rgb,c.a*uAlpha);}';
    const vsh = compileShader(g, g.VERTEX_SHADER, vs);
    const fsh = compileShader(g, g.FRAGMENT_SHADER, fs);
    if (!vsh || !fsh) return false;
    const p = g.createProgram();
    g.attachShader(p, vsh);
    g.attachShader(p, fsh);
    g.linkProgram(p);
    if (!g.getProgramParameter(p, g.LINK_STATUS)) {
        console.error('[chest-ad] program链接失败', g.getProgramInfoLog(p));
        return false;
    }
    S.prog = p;
    S.loc.aPos = g.getAttribLocation(p, 'aPos');
    S.loc.aUV = g.getAttribLocation(p, 'aUV');
    S.loc.uScreen = g.getUniformLocation(p, 'uScreen');
    S.loc.uRect = g.getUniformLocation(p, 'uRect');
    S.loc.uUV = g.getUniformLocation(p, 'uUV');
    S.loc.uTex = g.getUniformLocation(p, 'uTex');
    S.loc.uAlpha = g.getUniformLocation(p, 'uAlpha');
    S.loc.uAdd = g.getUniformLocation(p, 'uAdd');
    S.loc.uRot = g.getUniformLocation(p, 'uRot');
    const data = new Float32Array([
        0, 0, 0, 0,
        1, 0, 1, 0,
        0, 1, 0, 1,
        1, 1, 1, 1,
    ]);
    S.quad = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, S.quad);
    g.bufferData(g.ARRAY_BUFFER, data, g.STATIC_DRAW);
    return true;
}

function tryInitGL() {
    if (S.gl && S.prog) return true;
    const g = getGL();
    if (!g) return false;
    S.gl = g;
    return initProgram(g);
}

function createTex(g, source) {
    const t = g.createTexture();
    g.bindTexture(g.TEXTURE_2D, t);
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, source);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
    return t;
}

function make2dCanvas(w, h) {
    try {
        let c;
        if (typeof wx !== 'undefined' && wx.createOffscreenCanvas) {
            c = wx.createOffscreenCanvas({ type: '2d', width: w, height: h });
        }
        else {
            c = wx.createCanvas();
            c.width = w;
            c.height = h;
        }
        return c;
    }
    catch (e) {
        return null;
    }
}

function createSolidTex(g, r, gg, b, a) {
    const c = make2dCanvas(1, 1);
    if (!c) return null;
    const ctx = c.getContext('2d');
    ctx.fillStyle = `rgba(${r},${gg},${b},${a})`;
    ctx.fillRect(0, 0, 1, 1);
    return createTex(g, c);
}

function makeTextTexture(text, fontPx) {
    try {
        const px = Math.max(16, Math.round(fontPx));
        const c = make2dCanvas(2, 2);
        if (!c) return null;
        const ctx = c.getContext('2d');
        ctx.font = `bold ${px}px sans-serif`;
        const tw = ctx.measureText ? ctx.measureText(text).width : text.length * px;
        const w = Math.ceil(tw + 24);
        const h = Math.ceil(px * 1.5);
        c.width = w;
        c.height = h;
        ctx.font = `bold ${px}px sans-serif`;
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, w / 2, h / 2);
        return { tex: createTex(S.gl, c), w, h };
    }
    catch (e) {
        console.error('[chest-ad] 标题纹理创建失败', e);
        return null;
    }
}

function loadImage(src) {
    return new Promise((resolve) => {
        try {
            const img = (typeof wx !== 'undefined' && wx.createImage) ? wx.createImage() : new GameGlobal.Image();
            img.onload = () => resolve(img);
            img.onerror = (e) => {
                console.error('[chest-ad] 图片加载失败', src, e);
                resolve(null);
            };
            img.src = src;
        }
        catch (e) {
            console.error('[chest-ad] 图片创建失败', src, e);
            resolve(null);
        }
    });
}

function preparePanel() {
    if (S.prepared) return Promise.resolve(true);
    if (S.preparePromise) return S.preparePromise;
    S.preparePromise = (async () => {
        const g = S.gl;
        const jobs = [];
        const keys = ['bg', 'chest', 'glow', 'button', 'barBg', 'barFill'];
        keys.forEach((k) => {
            jobs.push(loadImage(CFG.img[k]).then((im) => {
                S.tex[k] = im ? createTex(g, im) : null;
            }));
        });
        await Promise.all(jobs);
        S.tex.mask = createSolidTex(g, 0, 0, 0, 1);
        S.tex.title = makeTextTexture(CFG.title, 41 * S.layoutSc);
        S.prepared = true;
        console.log(`[chest-ad][${Date.now()}] 面板素材准备完成`);
        return true;
    })();
    return S.preparePromise;
}

function saveGLState(g) {
    const s = {
        viewport: g.getParameter(g.VIEWPORT),
        blend: g.isEnabled(g.BLEND),
        depth: g.isEnabled(g.DEPTH_TEST),
        stencil: g.isEnabled(g.STENCIL_TEST),
        scissor: g.isEnabled(g.SCISSOR_TEST),
        cull: g.isEnabled(g.CULL_FACE),
        program: g.getParameter(g.CURRENT_PROGRAM),
        activeTex: g.getParameter(g.ACTIVE_TEXTURE),
        tex2d: g.getParameter(g.TEXTURE_BINDING_2D),
        buf: g.getParameter(g.ARRAY_BUFFER_BINDING),
        fb: g.getParameter(g.FRAMEBUFFER_BINDING),
        premul: g.getParameter(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL),
        bsRGB: g.getParameter(g.BLEND_SRC_RGB),
        bdRGB: g.getParameter(g.BLEND_DST_RGB),
        bsA: g.getParameter(g.BLEND_SRC_ALPHA),
        bdA: g.getParameter(g.BLEND_DST_ALPHA),
        attribEnabled: [],
    };
    for (let i = 0; i < 8; i++) {
        s.attribEnabled.push(g.getVertexAttrib(i, g.VERTEX_ATTRIB_ARRAY_ENABLED));
    }
    return s;
}

function restoreGLState(g, s) {
    if (!s) return;
    g.viewport(s.viewport[0], s.viewport[1], s.viewport[2], s.viewport[3]);
    if (s.blend) g.enable(g.BLEND); else g.disable(g.BLEND);
    if (s.depth) g.enable(g.DEPTH_TEST); else g.disable(g.DEPTH_TEST);
    if (s.stencil) g.enable(g.STENCIL_TEST); else g.disable(g.STENCIL_TEST);
    if (s.scissor) g.enable(g.SCISSOR_TEST); else g.disable(g.SCISSOR_TEST);
    if (s.cull) g.enable(g.CULL_FACE); else g.disable(g.CULL_FACE);
    g.useProgram(s.program);
    g.activeTexture(s.activeTex);
    g.bindTexture(g.TEXTURE_2D, s.tex2d);
    g.bindBuffer(g.ARRAY_BUFFER, s.buf);
    g.bindFramebuffer(g.FRAMEBUFFER, s.fb);
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, s.premul);
    g.blendFuncSeparate(s.bsRGB, s.bdRGB, s.bsA, s.bdA);
    for (let i = 0; i < 8; i++) {
        if (s.attribEnabled[i]) g.enableVertexAttribArray(i);
        else g.disableVertexAttribArray(i);
    }
}

function drawQuad(tex, x, y, w, h, alpha, uv, addBlend, rot) {
    const g = S.gl;
    g.useProgram(S.prog);
    g.activeTexture(g.TEXTURE0);
    g.bindTexture(g.TEXTURE_2D, tex);
    g.uniform2f(S.loc.uScreen, S.w, S.h);
    g.uniform4f(S.loc.uRect, x, y, w, h);
    g.uniform4f(S.loc.uUV, uv[0], uv[1], uv[2], uv[3]);
    g.uniform1f(S.loc.uAlpha, alpha);
    g.uniform1f(S.loc.uAdd, addBlend ? 1 : 0);
    g.uniform1f(S.loc.uRot, rot || 0);
    g.bindBuffer(g.ARRAY_BUFFER, S.quad);
    g.enableVertexAttribArray(S.loc.aPos);
    g.vertexAttribPointer(S.loc.aPos, 2, g.FLOAT, false, 16, 0);
    g.enableVertexAttribArray(S.loc.aUV);
    g.vertexAttribPointer(S.loc.aUV, 2, g.FLOAT, false, 16, 8);
    if (addBlend) {
        g.blendFunc(g.ONE, g.ONE);
    }
    else {
        g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
    }
    g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
    g.disableVertexAttribArray(S.loc.aPos);
    g.disableVertexAttribArray(S.loc.aUV);
}

let savedState = null;

function render() {
    if (!S.visible || !S.gl || !S.rect || !S.prepared) return;
    const g = S.gl;
    try {
        savedState = saveGLState(g);
        // Unity 已暂停，显式画到默认帧缓冲（屏幕），没有任何帧会再清掉它
        g.bindFramebuffer(g.FRAMEBUFFER, null);
        g.viewport(0, 0, S.w, S.h);
        g.disable(g.DEPTH_TEST);
        g.disable(g.STENCIL_TEST);
        g.disable(g.CULL_FACE);
        g.disable(g.SCISSOR_TEST);
        g.enable(g.BLEND);
        const R = S.rect;
        // 全屏遮罩
        if (S.tex.mask) drawQuad(S.tex.mask, 0, 0, S.w, S.h, CFG.maskAlpha, UV_FULL);
        // 面板底图
        if (S.tex.bg) drawQuad(S.tex.bg, R.bg.x, R.bg.y, R.bg.w, R.bg.h, 1, UV_FULL);
        // 宝箱光晕：旋转 + 呼吸，与参考 playad.js 的 updateGlow 一致
        if (S.tex.glow) {
            const t = Date.now();
            if (!S.lastGlowAt) S.lastGlowAt = t;
            const dt = Math.min(0.08, Math.max(0, (t - S.lastGlowAt) / 1000));
            S.lastGlowAt = t;
            S.glowRot = (S.glowRot || 0) + dt * 1.8 * 0.45;
            const a = 0.88 + Math.sin(t / 520) * 0.05;
            drawQuad(S.tex.glow, R.glow.x, R.glow.y, R.glow.w, R.glow.h, a, UV_FULL, true, S.glowRot);
        }
        // 宝箱
        if (S.tex.chest) drawQuad(S.tex.chest, R.chest.x, R.chest.y, R.chest.w, R.chest.h, 1, UV_FULL);
        // 标题
        if (S.tex.title) {
            const t = S.tex.title;
            drawQuad(t.tex, (S.w - t.w) / 2, S.titleTop, t.w, t.h, 1, UV_FULL);
        }
        // 进度条
        if (S.tex.barBg) drawQuad(S.tex.barBg, R.bar.x, R.bar.y, R.bar.w, R.bar.h, 1, UV_FULL);
        const pct = Math.max(0, Math.min(1, S.progress / CFG.max));
        if (S.tex.barFill && pct > 0.004) {
            const fillH = 40 * S.layoutSc;
            const pad = (R.bar.h - fillH) / 2;
            drawQuad(S.tex.barFill, R.bar.x, R.bar.y + pad, Math.max(1, R.bar.w * pct), fillH, 1, [0, 0, pct, 1]);
        }
        // 按钮
        if (S.tex.button) drawQuad(S.tex.button, R.btn.x, R.btn.y, R.btn.w, R.btn.h, 1, UV_FULL);
        restoreGLState(g, savedState);
        savedState = null;
    }
    catch (e) {
        console.error('[chest-ad] 渲染失败', e);
        try { restoreGLState(g, savedState); }
        catch (e2) { }
        savedState = null;
    }
}

// 清掉画布上的面板（恢复 Unity 前调用，避免残留一帧）
function clearOverlay() {
    if (!S.gl) return;
    const g = S.gl;
    try {
        const s = saveGLState(g);
        g.bindFramebuffer(g.FRAMEBUFFER, null);
        g.viewport(0, 0, S.w, S.h);
        g.disable(g.SCISSOR_TEST);
        g.clearColor(0, 0, 0, 0);
        g.clear(g.COLOR_BUFFER_BIT);
        restoreGLState(g, s);
    }
    catch (e) {
        console.error('[chest-ad] 清理画布失败', e);
    }
}

// ==================== 布局 / 交互 ====================

// 与参考 playad.js 完全一致：设计值是 750 宽画布（375@2x）下的设备像素，
// 高屏按 (h/w)/(667/375) 放大 sc。
function computeLayout() {
    try {
        const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        S.dpr = info.pixelRatio || 2;
        S.w = (GameGlobal.canvas && GameGlobal.canvas.width) || Math.round((info.windowWidth || 375) * S.dpr);
        S.h = (GameGlobal.canvas && GameGlobal.canvas.height) || Math.round((info.windowHeight || 667) * S.dpr);

        let sc = 1;
        const ratio = S.h / S.w;
        if (ratio > 667 / 375) sc = ratio / (667 / 375);
        if (!(sc > 0)) sc = 1;
        S.layoutSc = sc;
        const m = (v) => (Number(v) || 0) * sc;

        const groupH = m(537);
        const groupTop = Math.max(20, (S.h - groupH) / 2);
        const centerX = S.w / 2;

        const bgW = m(570);
        const bgH = m(260);
        const chestW = m(312);
        const chestH = m(258);
        const barW = m(470);
        const barH = m(43);
        const btnW = m(322);
        const btnH = m(127);

        S.rect = {
            bg: { x: centerX - bgW / 2, y: groupTop + m(-330), w: bgW, h: bgH },
            chest: { x: centerX - chestW / 2, y: groupTop + m(100), w: chestW, h: chestH },
            bar: { x: centerX - barW / 2, y: groupTop + m(550), w: barW, h: barH },
            btn: { x: centerX - btnW / 2, y: S.h - btnH - S.h * 0.01, w: btnW, h: btnH },
        };
        // 光效：参考 playad.js 的 createGlow(radius*3.9)，大小为宝箱的约 2.65 倍
        const gs = Math.max(chestW, chestH) * 2.652;
        S.rect.glow = {
            x: centerX - gs / 2,
            y: groupTop + m(100) + chestH / 2 - gs / 2,
            w: gs,
            h: gs,
        };
        // 标题在面板底图下沿（groupTop - 70*sc），与参考 playad.js 相同
        S.titleTop = Math.round(groupTop + m(-70));
    }
    catch (e) {
        console.error('[chest-ad] 布局计算失败', e);
    }
}

function onTouchEnd(e) {
    if (!S.visible || S.completed || S.adShowing || !S.rect) return;
    const now = Date.now();
    if (now - S.lastTapAt < 80) return;
    const touch = (e && e.changedTouches && e.changedTouches[0]) || (e && e.touches && e.touches[0]);
    if (!touch) return;
    const x = touch.clientX * S.dpr;
    const y = touch.clientY * S.dpr;
    const inRect = (r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
    // 只有底部按钮算点击（与参考 playad.js 一致）
    if (inRect(S.rect.btn)) {
        S.lastTapAt = now;
        if (!S.firstClickAt) S.firstClickAt = now;
        S.progress = Math.min(CFG.max, S.progress + CFG.clickAdd);
        if (S.progress >= CFG.max) {
            S.progress = CFG.max;
            playAd('complete');
        }
    }
}

function startTick() {
    stopTick();
    S.lastTickAt = Date.now();
    S.timer = setInterval(() => {
        if (!S.visible || S.completed || S.adShowing) return;
        const t = Date.now();
        const dt = Math.max(0, t - S.lastTickAt) / 1000;
        S.lastTickAt = t;
        if (S.progress > 0) S.progress = Math.max(0, S.progress - CFG.decayPerSecond * dt);
    }, 200);
}

function stopTick() {
    if (S.timer) clearInterval(S.timer);
    S.timer = null;
}

// ==================== 激励视频广告 ====================

function getRewardedAd() {
    if (S.ad) return S.ad;
    try {
        if (typeof wx === 'undefined' || !wx.createRewardedVideoAd) return null;
        const sysInfo = wx.getSystemInfoSync();
        if (compareVersion(sysInfo.SDKVersion, '2.0.4') < 0) return null;
        S.ad = wx.createRewardedVideoAd({ adUnitId: CFG.adUnitId });
        S.ad.onError((err) => console.error('[chest-ad] 广告错误', err));
        S.ad.onClose((res) => {
            console.log('[chest-ad] 广告关闭', res && res.isEnded);
            if (res && res.isEnded) {
                try {
                    wx.showToast({ title: '宝箱已打开', icon: 'success', duration: 1500 });
                }
                catch (e) { }
            }
            complete();
        });
    }
    catch (e) {
        console.error('[chest-ad] 广告创建失败', e);
    }
    return S.ad;
}

function playAd(reason) {
    if (S.adShowing || S.completed) return;
    S.adShowing = true;
    const ad = getRewardedAd();
    if (!ad) {
        console.log('[chest-ad] 无广告实例，跳过', reason);
        complete();
        return;
    }
    Promise.resolve()
        .then(() => ad.load())
        .then(() => ad.show())
        .then(() => {
            console.log('[chest-ad] 播放成功', reason);
        })
        .catch((err) => {
            console.error('[chest-ad] 播放失败：', err);
            complete();
        });
}

function complete() {
    if (S.completed) return;
    S.completed = true;
    S.adShowing = false;
    setTimeout(hideChest, CFG.completeHideMs);
}

// ==================== 显示 / 隐藏 ====================

function doShow() {
    computeLayout();
    // 先暂停 Unity：游戏冻结、画面保留，也不会响应点击
    pauseUnity();
    // 宝箱显示期间隐藏游戏底部 banner
    hideGameBanners();
    S.completed = false;
    S.adShowing = false;
    S.progress = 0;
    S.firstClickAt = 0;
    S.lastTapAt = 0;
    S.visible = true;
    preparePanel().catch((e) => {
        console.error('[chest-ad] 面板素材准备失败', e);
    });
    startTick();
    console.log(`[chest-ad][${Date.now()}] 宝箱面板已弹出（Unity 已暂停）`);
}

function showChest() {
    if (S.visible) return true;
    if (!tryInitGL()) {
        // GL 未就绪（引擎还在初始化），等待渲染循环里重试
        S.pendingShow = true;
        return false;
    }
    doShow();
    return true;
}

function hideChest() {
    if (!S.visible) return;
    S.visible = false;
    stopTick();
    clearOverlay();
    resumeUnity();
    // 宝箱关闭后恢复游戏底部 banner
    showGameBanners();
    console.log(`[chest-ad][${Date.now()}] 宝箱面板已关闭（Unity 已恢复，banner 已恢复）`);
}

// 渲染循环：面板可见时每帧重画（光晕动画），并在 GL 就绪后补显示
function step() {
    try {
        if (S.pendingShow && !S.visible && !S.completed) {
            if (tryInitGL()) {
                S.pendingShow = false;
                doShow();
            }
        }
        if (S.visible) render();
        // 每 ~2 秒写一次状态，方便排查
        if (!S._lastDump || Date.now() - S._lastDump > 2000) {
            S._lastDump = Date.now();
            writeMarker('chest_state.txt', JSON.stringify({
                t: Date.now(),
                visible: S.visible,
                pendingShow: S.pendingShow,
                paused: S.paused,
                completed: S.completed,
                gl: !!S.gl,
                prog: !!S.prog,
                prepared: S.prepared,
                rect: !!S.rect,
                w: S.w,
                h: S.h,
                ad: !!S.ad,
            }));
        }
    }
    catch (e) {
        console.error('[chest-ad] loop error', e);
        writeMarker('chest_error.txt', `${Date.now()} ${(e && e.message) || e}`);
    }
    S.raf = requestAnimationFrame(step);
}

// ==================== 兜底：原生弹窗 ====================

function fallbackNative() {
    if (S.nativeShown) return;
    S.nativeShown = true;
    try {
        wx.showModal({
            title: '宝箱奖励',
            content: '看视频广告即可打开宝箱',
            confirmText: '看广告',
            cancelText: '先不要',
            success(res) {
                if (!res.confirm) return;
                S.completed = false;
                playAd('modal');
            },
        });
    }
    catch (e) {
        console.error('[chest-ad] 兜底弹窗失败', e);
    }
}

// ==================== 入口 ====================

export function initChestAd() {
    if (S.inited) return false;
    S.inited = true;
    if (!canShowAd()) {
        console.log(`[chest-ad][${Date.now()}] 启动场景不在白名单，未启用宝箱广告`);
        return false;
    }
    try {
        if (wx.onTouchEnd) wx.onTouchEnd(onTouchEnd);
    }
    catch (e) { }
    // 尽早接管 banner 创建（游戏 C# 在引擎启动后才会创建广告，此时接管能全部捕获）
    installBannerHook();
    // 渲染循环（注册早于 Unity 主循环，帧序稳定）
    S.raf = requestAnimationFrame(step);
    // 广告播放期间 wx.onShow 可能恢复 Unity，面板还在时重新暂停
    try {
        if (wx.onShow) {
            wx.onShow(() => {
                if (S.visible && !S.completed && S.paused === false) pauseUnity();
            });
        }
    }
    catch (e) { }
    S.showRequestedAt = Date.now();
    setTimeout(() => {
        if (!showChest()) {
            // 等到 readyTimeoutMs 仍未就绪则兜底弹窗
            setTimeout(() => {
                if (S.pendingShow && !S.visible && !S.nativeShown) {
                    S.pendingShow = false;
                    fallbackNative();
                }
            }, CFG.readyTimeoutMs);
        }
    }, CFG.showDelayMs);
    console.log(`[chest-ad][${Date.now()}] 宝箱广告已启用（暂停 Unity + WebGL 覆盖层模式）`);
    return true;
}

const api = {
    init: initChestAd,
    show: showChest,
    hide: hideChest,
    canShowAd,
    configure(opt) {
        if (opt) Object.assign(CFG, opt);
        return api;
    },
    _state: S,
    _config: CFG,
};

if (typeof GameGlobal !== 'undefined') GameGlobal.ChestAdPanel = api;

export default api;
