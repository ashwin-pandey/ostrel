package dev.local.ostrel.x7q4m2

import android.os.Bundle
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        // Ostrel's own native plugins; the stock ones (SQLite, Filesystem, Network) are registered by Capacitor from its plugin list.
        StorageRoot.ensureLayout(this)
        registerPlugin(DevicePlugin::class.java)
        registerPlugin(SecretsPlugin::class.java)
        registerPlugin(DbCryptoPlugin::class.java)
        registerPlugin(NetPlugin::class.java)
        registerPlugin(BackupPlugin::class.java)
        registerPlugin(SystemPlugin::class.java)
        registerPlugin(SigningPlugin::class.java)
        registerPlugin(JvmServerPlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}
