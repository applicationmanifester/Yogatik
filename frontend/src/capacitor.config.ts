// Capacitor config for Android/iOS mobile builds
// Mobile parity roadmap:
// - Desktop-specific tools (shell, full filesystem access) are gated behind capability checks
// - Mobile uses file picker API instead of unrestricted fs access
// - Browser agent limited to in-app WebView (no external browser automation)
// - Animation studio uses local video generation only (no ComfyUI server on mobile)

export const capacitorConfig = {
  appId: 'com.yogatik.ai',
  appName: 'Yogatik AI',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    iosScheme: 'https',
    cleartext: false,
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 2000,
      backgroundColor: '#ffffff',
      androidSpinnerStyle: 'large',
      iosSpinnerStyle: 'small',
      spinnerColor: '#6366f1',
      showSpinner: true,
    },
    Keyboard: {
      resize: 'body',
      style: 'dark',
      resizeOnFullScreen: true,
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#ffffff',
    },
    Filesystem: {
      // Mobile scoped storage - no unrestricted root access
      scopedStorage: true,
    },
  },
};

export const MOBILE_CAPABILITY_MAP = {
  // Capability -> mobile support status
  fs.readFile: 'limited',       // via file picker only
  fs.writeFile: 'limited',      // via documents directory only
  fs.shellAccess: 'unsupported', // no shell on mobile
  fs.fullFileSystem: 'unsupported', // no root filesystem access
  browser.automation: 'limited', // in-app WebView only
  video.localGeneration: 'supported', // SVD/AnimateDiff local
  video.comfyUI: 'unsupported', // no ComfyUI server on mobile
  audio.generation: 'supported', // Kokoro TTS local
  mcp.client: 'supported', // stdio MCP over local pipes
  agent.loop: 'supported', // full agentic loop supported
};

export default capacitorConfig;
