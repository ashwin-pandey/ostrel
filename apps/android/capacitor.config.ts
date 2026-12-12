import type { CapacitorConfig } from '@capacitor/cli';

// The Android app. The application id is the one the signed builds already carry: changing it later would install a different app
// with empty data.
const config: CapacitorConfig = {
  appId: 'dev.local.ostrel.x7q4m2',
  appName: 'Ostrel',
  webDir: 'dist',
};

export default config;
