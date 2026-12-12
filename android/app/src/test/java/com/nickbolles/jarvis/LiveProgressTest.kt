package com.nickbolles.jarvis

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.nickbolles.jarvis.push.LiveProgress
import com.nickbolles.jarvis.push.LiveProgressDismissReceiver
import com.nickbolles.jarvis.push.Notifications
import com.nickbolles.jarvis.web.TwaLauncherActivity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The live task card: built from Atlas's run_progress data messages, opening the task chat in the web app. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [36], application = TestApp::class)
class LiveProgressTest {
    private val ctx = ApplicationProvider.getApplicationContext<android.app.Application>()
    private val nm = ctx.getSystemService(NotificationManager::class.java)

    private fun data(state: String = "running", step: Int = 2, seq: Long = 1, steps: Int = 4) = mapOf(
        "type" to "run_progress",
        "runId" to "run_1",
        "ref" to "R-7",
        "itemId" to "wk_1",
        "title" to "Fix the bottom bar",
        "state" to state,
        "step" to step.toString(),
        "steps" to steps.toString(),
        "text" to "Running the checks",
        "segments" to "drpp".take(steps),
        "url" to "/areas?item=wk_1&tab=chat&session=R-7",
        "seq" to seq.toString(),
    )

    private fun card(): Notification? = shadowOf(nm).getNotification(LiveProgress.tag("run_1"), LiveProgress.NOTIF_ID)

    @Before fun setUp() {
        shadowOf(nm).setNotificationsEnabled(true)
        shadowOf(ctx).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        Notifications.createChannels(ctx)
    }

    @Test fun parsesAndClampsTheMessage() {
        val u = LiveProgress.parse(data(step = 9))!!
        assertEquals(4, u.step)
        assertEquals("Step 4 of 4", u.label)
        assertNull(LiveProgress.parse(mapOf("type" to "notification", "runId" to "x")))
        assertEquals("/areas", LiveProgress.parse(data() + ("url" to "https://evil.example/x"))!!.url)
    }

    @Test fun cardsBuildOnThisAndOlderAndroid() {
        // Called directly so a build error shows here instead of being swallowed by handle().
        val u = LiveProgress.parse(data())!!
        assertNotNull(LiveProgress.buildLive(ctx, u))
        assertNotNull(LiveProgress.buildDone(ctx, u))
    }

    @Test fun runningRunShowsAPromotedProgressCardThatOpensTheTaskChat() {
        LiveProgress.handle(ctx, data())
        val n = card()!!
        assertEquals(Notifications.CH_RUNNING, n.channelId)
        assertTrue(n.flags and Notification.FLAG_ONGOING_EVENT != 0)
        assertTrue(n.extras.getBoolean(LiveProgress.EXTRA_REQUEST_PROMOTED_ONGOING))
        assertEquals("2/4", n.extras.getString(LiveProgress.EXTRA_SHORT_CRITICAL_TEXT))
        assertTrue(n.extras.getString(Notification.EXTRA_TEMPLATE).orEmpty().endsWith("ProgressStyle"))
        assertEquals("Fix the bottom bar", n.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals("Open task", n.actions.single().title.toString())
        val open = shadowOf(n.contentIntent).savedIntent
        assertEquals(ComponentName(ctx, TwaLauncherActivity::class.java), open.component)
        assertEquals("jarvis://open/areas?item=wk_1&tab=chat&session=R-7", open.dataString)
    }

    @Test fun olderUpdatesAreDroppedAndTerminalStatesSwapTheCard() {
        LiveProgress.handle(ctx, data(step = 3, seq = 5))
        LiveProgress.handle(ctx, data(step = 2, seq = 4))
        assertTrue(card()!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString().startsWith("Step 3 of 4"))

        LiveProgress.handle(ctx, data(state = "done", step = 4, seq = 6))
        val done = card()!!
        assertFalse(done.flags and Notification.FLAG_ONGOING_EVENT != 0)
        assertTrue(done.flags and Notification.FLAG_AUTO_CANCEL != 0)

        LiveProgress.handle(ctx, data(state = "failed", seq = 1))
        assertNull(card())
    }

    @Test fun aSwipedCardStaysAwayUntilTheRunEnds() {
        LiveProgress.handle(ctx, data(seq = 1))
        nm.cancel(LiveProgress.tag("run_1"), LiveProgress.NOTIF_ID)
        LiveProgressDismissReceiver().onReceive(ctx, Intent(LiveProgress.ACTION_DISMISSED).putExtra(LiveProgress.EXTRA_RUN, "run_1"))
        LiveProgress.handle(ctx, data(step = 3, seq = 2))
        assertNull(card())
        LiveProgress.handle(ctx, data(state = "done", step = 4, seq = 3))
        assertNull(card())
        // A later run with the same id (after done) is shown again.
        LiveProgress.handle(ctx, data(seq = 4))
        assertNotNull(card())
    }

    @Test fun noStepsFallsBackToTextAndHasNoBar() {
        LiveProgress.handle(ctx, data(steps = 0, step = 0) + ("state" to "waiting"))
        val n = card()!!
        assertTrue(n.extras.getString(Notification.EXTRA_TEMPLATE).orEmpty().endsWith("BigTextStyle"))
        assertTrue(n.extras.getCharSequence(Notification.EXTRA_BIG_TEXT).toString().startsWith("Needs you"))
    }
}
