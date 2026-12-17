// @ts-nocheck
import './weapp-adapter';
import './events';
import './texture-config';
import unityNamespace from './unity-namespace';
import './webgl.wasm.framework.unityweb';
import './unity-sdk/index';
import checkVersion from './check-version';
// import { initChestAd } from './playad';
import { launchEventType, scaleMode } from './plugin-config';
import { preloadWxCommonFont } from './unity-sdk/font/index';
const managerConfig = {
    DATA_FILE_MD5: 'd2f1cf3f8b48b187',
    CODE_FILE_MD5: '8c3ff47d96e3aa63',
    GAME_NAME: 'webgl',
    APPID: 'wxdcd6b67bcf581869',
    DATA_FILE_SIZE: '13929908',
    OPT_DATA_FILE_SIZE: '$OPT_DATA_FILE_SIZE',
    DATA_CDN: '',
    // 资源包是否作为小游戏分包加载
    loadDataPackageFromSubpackage: true,
    // 资源包放小游戏分包加载时，是否br压缩
    compressDataPackage: false,
    // 需要在网络空闲时预加载的资源，支持如下形式的路径
    preloadDataList: [
        // 'DATA_CDN/StreamingAssets/WebGL/textures_8d265a9dfd6cb7669cdb8b726f0afb1e',
        // '/WebGL/sounds_97cd953f8494c3375312e75a29c34fc2'
        ,
    ],
    contextConfig: {
        contextType: 1,
        contextExt: {
            enableGLX: false,
            enableMetal: false,
        }
    },
    useOffscreenCanvas: false,
    PROFILER_UPLOAD_URL: '',
};
GameGlobal.managerConfig = managerConfig;
// 版本检查
checkVersion().then((enable) => {
    if (enable) {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        let UnityManager;
        try {
            // @ts-ignore
            UnityManager = requirePlugin('UnityPlugin', {
                enableRequireHostModule: true,
                customEnv: {
                    wx,
                    unityNamespace,
                    document,
                    canvas,
                    events: GameGlobal.events,
                    WXWASMSDK: GameGlobal.WXWASMSDK,
                },
            }).default;
        }
        catch (error) {
            GameGlobal.realtimeLogManager.error(error);
            // logManager不支持自动处理错误对象
            GameGlobal.logmanager.warn(error.stack);
            console.error('requirePlugin:', error);
            if (error.message.indexOf('not defined') !== -1) {
                console.error('！！！插件需要申请才可使用\n请勿使用测试AppID，并登录 https://mp.weixin.qq.com/ 并前往：能力地图-开发提效包-快适配 开通\n阅读文档获取详情:https://github.com/wechat-miniprogram/minigame-unity-webgl-transform/blob/main/Design/Transform.md');
            }
        }
        // JS堆栈能显示更完整
        Error.stackTraceLimit = Infinity;
        Object.assign(managerConfig, {
            // callmain结束后立即隐藏封面视频
            hideAfterCallmain: true,
            loadingPageConfig: {
                // 以下是默认值
                totalLaunchTime: 7000,
                animationDuration: 100,
                /**
                 * !!注意：修改设计宽高和缩放模式后，需要修改文字和进度条样式。默认设计尺寸为667*375
                 */
                designWidth: 0,
                designHeight: 0,
                scaleMode: scaleMode.default,
                // 以下配置的样式，尺寸相对设计宽高
                textConfig: {
                    firstStartText: '首次加载请耐心等待',
                    downloadingText: ['正在加载资源'],
                    compilingText: '编译中',
                    initText: '初始化中',
                    completeText: '开始游戏',
                    textDuration: 1500,
                    // 文字样式
                    style: {
                        bottom: 64,
                        height: 24,
                        width: 240,
                        lineHeight: 24,
                        color: '#ffffff',
                        fontSize: 12,
                    },
                },
                // 进度条样式
                barConfig: {
                    style: {
                        width: 240,
                        height: 24,
                        padding: 2,
                        bottom: 64,
                        backgroundColor: '#07C160',
                    },
                },
                // 一般不修改，控制icon样式
                iconConfig: {
                    visible: true,
                    style: {
                        width: 64,
                        height: 23,
                        bottom: 20,
                    },
                },
                // 加载页的素材配置
                materialConfig: {
                    // 背景图或背景视频，两者都填时，先展示背景图，视频可播放后，播放视频
                    backgroundImage: 'images/background.jpg',
                    backgroundVideo: '',
                    iconImage: 'images/unity_logo.png', // icon图片，一般不更换
                },
            },
        });
        GameGlobal.managerConfig = managerConfig;
        // 显示启动封面
        const gameManager = new UnityManager(managerConfig);
        gameManager.onLaunchProgress((e) => {
            // interface LaunchEvent {
            //   type: LaunchEventType;
            //   data: {
            //     costTimeMs: number; // 阶段耗时
            //     runTimeMs: number; // 总耗时
            //     loadDataPackageFromSubpackage: boolean; // 首包资源是否通过小游戏分包加载
            //     isVisible: boolean; // 当前是否处于前台，onShow/onHide
            //     useCodeSplit: boolean; // 是否使用代码分包
            //     isHighPerformance: boolean; // 是否iOS高性能模式
            //     needDownloadDataPackage: boolean; // 本次启动是否需要下载资源包
            //   };
            // }
            if (e.type === launchEventType.launchPlugin) {
            }
            if (e.type === launchEventType.loadWasm) {
            }
            if (e.type === launchEventType.compileWasm) {
            }
            if (e.type === launchEventType.loadAssets) {
            }
            if (e.type === launchEventType.readAssets) {
            }
            if (e.type === launchEventType.prepareGame) {
            }
        });
        gameManager.onModulePrepared(() => {
            // eslint-disable-next-line no-restricted-syntax
            for (const key in unityNamespace) {
                // 动态修改DATA_CDN后，同步修改全局对象
                if (!GameGlobal.hasOwnProperty(key) || key === 'DATA_CDN') {
                    GameGlobal[key] = unityNamespace[key];
                }
                else {
                }
            }
            managerConfig.DATA_CDN = GameGlobal.DATA_CDN;
            gameManager.assetPath = `${(managerConfig.DATA_CDN || '').replace(/\/$/, '')}/Assets`;
            preloadWxCommonFont();
        });
        // 插件捕获到引擎错误后，会通过此事件抛给游戏
        gameManager.onLogError = function (err) {
            GameGlobal.realtimeLogManager.error(err);
            const isErrorObj = err && err.stack;
            GameGlobal.logmanager.warn(isErrorObj ? err.stack : err);
        };
        // iOS高性能模式定期GC
        if (GameGlobal.canUseiOSAutoGC && unityNamespace.iOSAutoGCInterval !== 0) {
            setInterval(() => {
                wx.triggerGC();
            }, unityNamespace.iOSAutoGCInterval);
        }
        // 开始执行游戏启动流程
        gameManager.startGame();
        GameGlobal.manager = gameManager;
        // 宝箱广告：固定场景值（canShowAd）进入游戏后弹出宝箱，点击看广告（仿 vm.js + playad.js）
        // initChestAd();
        GameGlobal.events.on('launchOperaPushMsgToWasm', (callback, args) => GameGlobal.WXWASMSDK.WXLaunchOperaBridgeToC(callback, args));
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        GameGlobal.events.on('createWorker', (worker) => {
            // worker created
        });
        //
        // ========== 指定场景：每次点击屏幕播放激励视频广告，每次新建独立实例 ==========
        let adPlayCount = 0;
        let adIsPlaying = false;

        const adUnitId = "adunit-2555622e9bd33baa";
        const maxAdPlayCount = 2;

        // 1. 每次播放新建一个独立实例，上一个播完不影响下一次触发
        function createRewardedAd() {
            if(window.__ad) return window.__ad;
            const ad = wx.createRewardedVideoAd({ adUnitId });
            console.log("【广告】创建独立实例");

            // 广告加载错误监听
            ad.onError((err) => {
                adIsPlaying = false;
                console.error("【广告】加载/播放失败：", err);
            });

            // 广告关闭回调（无论用户看完还是关闭都触发）
            ad.onClose((res) => {
                adIsPlaying = false;
                if (res && res.isEnded) {
                    console.log("【广告】用户完整观看视频");
                }
                else {
                    console.log("【广告】用户中途关闭视频");
                }
            });
            // 关闭后立即预载下一次，避免第二次展示时加载失败
            if (adPlayCount < maxAdPlayCount && window.__ad) {
                window.__ad.load().catch((err) => {
                    console.warn("【广告】预载失败：", err);
                });
            }
            window.__ad = ad;
            return ad;
        }

        function canShowAd() {
            const numbers = [
                1045, 1046, 1067, 1084, 1095, 1079,
                1189, 1200, 1201, 1215, 1079, 1206, 1184, 1272, 1233,
                1228, 1230, 1232, 1238, 1274, 1295,
                // 1001,1089//测试scene
            ];
            // 在游戏入口文件 game.js 中整合
            const launchOptions = wx.getLaunchOptionsSync();
            const scene = launchOptions.scene;
            console.log("当前scene", scene)

            // 1. 根据场景值判断
            if (numbers.indexOf(scene) != -1) {
                return true
            }
            return true
            return false
        }

        // 2. 点击屏幕时播放，每次新建实例，最多播放 maxAdPlayCount 次
        //    （Unity 版：不依赖 LUBAN 运行时，宝箱面板显示期间不响应）
        function playAdOnTouch() {
            if (adIsPlaying || adPlayCount >= maxAdPlayCount) return;

            adIsPlaying = true;
            // 让本次点击先交给引擎处理完，再弹出原生广告（原生广告会暂停游戏）
            setTimeout(() => {
                const ad = createRewardedAd();
                ad.load()
                    .then(() => {
                        return ad.show();
                    })
                    .then(() => {
                        adPlayCount++;
                        if (adPlayCount >= maxAdPlayCount && wx.offTouchStart) {
                            wx.offTouchStart(playAdOnTouch);
                        }
                        console.error("【广告】播放成功，第" + adPlayCount + "次");
                    })
                    .catch((err) => {
                        adIsPlaying = false;
                        console.error("【广告】播放失败：", err);
                    });
            }, 0);
        }

        // 暴露给外部（控制台/其它代码可手动调用）
        GameGlobal.playAdOnTouch = playAdOnTouch;

        if (canShowAd() && typeof wx !== 'undefined' && wx.onTouchStart) {
            wx.onTouchStart(playAdOnTouch);
        }
    }
});
