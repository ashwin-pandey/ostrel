import type { CapacitorConfig } from '@capacitor/cli';

// The bundle identifier is provisional: it must be globally unique for Apple signing and the real one is chosen
// before the first install anyone cares about (changing it later starts the app with empty data).
const config: CapacitorConfig = {
  appId: 'dev.local.ostrel.x7q4m2',
  appName: 'Ostrel',
  webDir: 'dist',
};

export default config;
