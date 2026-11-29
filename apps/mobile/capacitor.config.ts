import type { CapacitorConfig } from '@capacitor/cli';

// The bundle identifier is provisional: it must be globally unique for Apple signing and the real one is chosen
// before the first install anyone cares about (changing it later starts the app with empty data).
const config: CapacitorConfig = {
  appId: 'dev.local.ostrel.x7q4m2',
  appName: 'Ostrel',
  webDir: 'dist',
  // The CSS owns the safe areas (env(safe-area-inset-*)); a native inset on top of it would shift and shrink the page.
  ios: { contentInset: 'never' },
  plugins: {
    CapacitorSQLite: {
      // Decision D9: the database file is encrypted with a key held only in the Keychain. The native DbCrypto plugin writes the key
      // under this prefix, and the SQLite plugin reads it from there when it opens the file. The file lives in the storage root
      // (not the plugin's default Documents folder) so core's file port can swap an encrypted copy into place.
      iosIsEncryption: true,
      iosKeychainPrefix: 'ostrel',
      iosDatabaseLocation: 'Library/Application Support/ostrel/db',
    },
  },
};

export default config;
