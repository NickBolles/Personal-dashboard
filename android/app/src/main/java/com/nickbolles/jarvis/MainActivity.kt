package com.nickbolles.jarvis

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import com.nickbolles.jarvis.data.AppGraph
import com.nickbolles.jarvis.data.PairingState
import com.nickbolles.jarvis.push.PushRegistrar
import com.nickbolles.jarvis.ui.nav.AtlasRoot
import com.nickbolles.jarvis.ui.nav.LaunchRequest
import com.nickbolles.jarvis.web.TwaLauncherActivity
import com.nickbolles.jarvis.widgets.WidgetUpdater
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val requests = MutableStateFlow<LaunchRequest?>(null)
    private val askNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) { handOffAfterSetup() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        requests.value = LaunchRequest.from(intent)
        setContent { AtlasRoot(requests) }

        val graph = AppGraph.get(this)
        lifecycleScope.launch {
            graph.pairingState.filterIsInstance<PairingState.Paired>().first()
            val ask = Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            if (ask) askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
            // In the background: a slow or failing push registration must never hold up the hand-off.
            graph.launch {
                PushRegistrar.register(graph)
                graph.prefs.refresh()
            }
            WidgetUpdater.requestRefresh(this@MainActivity)
            // Launched for first-run setup: with no permission prompt open, go on to the web app now.
            if (!ask) handOffAfterSetup()
        }
    }

    /** First-run setup from the launcher (unpaired phone) is done: open the web app in its place. */
    private fun handOffAfterSetup() {
        if (!intent.getBooleanExtra(TwaLauncherActivity.EXTRA_SETUP, false) || isFinishing) return
        intent.removeExtra(TwaLauncherActivity.EXTRA_SETUP)
        startActivity(TwaLauncherActivity.intent(this, "/home"))
        finish()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        LaunchRequest.from(intent)?.let { requests.value = it }
    }
}
