import type { CapacitorConfig } from '@capacitor/cli';
const config: CapacitorConfig = {
  appId: 'com.mohamed.voiceassistant',
  appName: 'مساعد محمد',
  webDir: 'www',
  server: { androidScheme: 'https' },
  android: { allowMixedContent: false }
};
export default config;
