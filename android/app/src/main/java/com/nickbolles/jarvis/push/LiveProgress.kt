package com.nickbolles.jarvis.push

import android.app.Notification
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.nickbolles.jarvis.R

/**
 * Live task progress (docs/android.md): one ongoing card per agent run, replaced in place by Atlas's silent
 * `run_progress` FCM data messages. On Android 16+ it is a Live Update (ProgressStyle, one segment per step,
 * the Atlas mark on the current step), which One UI 8 also shows in the Now Bar. The app is a companion: the
 * card and its Open task button open the task's chat in the web app (TwaLauncherActivity), nothing native.
 *
 * Running and waiting keep the card; done swaps it for a plain dismissible card; failed (or an ended session)
 * takes it down, since Atlas already alerts for those. An update older than the last one shown is dropped, and
 * a card you swiped away stays away until that run ends.
 */
object LiveProgress {
    const val TYPE = "run_progress"
    const val ACTION_DISMISSED = "com.nickbolles.jarvis.LIVE_DISMISSED"
    const val EXTRA_RUN = "runId"
    /** Every card shares this id; the tag (run id) tells them apart. */
    const val NOTIF_ID = 7301
    /** A card nobody updates (Atlas unreachable, setting turned off) goes away on its own; runs heartbeat every 30 min. */
    const val STALE_AFTER_MS = 3 * 60 * 60_000L
    private const val PREFS = "live_progress"
    private const val SEG = 100
    const val EXTRA_REQUEST_PROMOTED_ONGOING = "android.requestPromotedOngoing"
    const val EXTRA_SHORT_CRITICAL_TEXT = "android.shortCriticalText"

    data class Update(
        val runId: String,
        val title: String,
        val state: String,
        val step: Int,
        val steps: Int,
        val text: String,
        val segments: String,
        val url: String,
        val seq: Long,
    ) {
        val label: String get() = if (steps > 0) "Step $step of $steps" else if (state == "waiting") "Needs you" else "Working"
    }

    fun tag(runId: String) = "run:$runId"

    fun parse(data: Map<String, String>): Update? {
        if (data["type"] != TYPE) return null
        val runId = data["runId"]?.takeIf { it.isNotBlank() } ?: return null
        val steps = data["steps"]?.toIntOrNull()?.coerceIn(0, 20) ?: 0
        return Update(
            runId = runId,
            title = data["title"]?.takeIf { it.isNotBlank() } ?: "Atlas task",
            state = data["state"] ?: "running",
            step = (data["step"]?.toIntOrNull() ?: 0).coerceIn(0, steps),
            steps = steps,
            text = data["text"].orEmpty(),
            segments = data["segments"].orEmpty().take(steps),
            url = data["url"]?.takeIf { it.startsWith("/") } ?: "/areas",
            seq = data["seq"]?.toLongOrNull() ?: 0L,
        )
    }

    fun handle(context: Context, data: Map<String, String>) {
        val u = parse(data) ?: return
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (u.seq <= prefs.getLong("seq:${u.runId}", 0L)) return
        val nm = NotificationManagerCompat.from(context)
        val terminal = u.state == "done" || u.state == "failed"
        val dismissed = prefs.getBoolean("dismissed:${u.runId}", false)
        if (terminal) prefs.edit().remove("seq:${u.runId}").remove("dismissed:${u.runId}").apply()
        else prefs.edit().putLong("seq:${u.runId}", u.seq).apply()
        if (!nm.areNotificationsEnabled()) return
        runCatching {
            when {
                u.state == "failed" -> nm.cancel(tag(u.runId), NOTIF_ID)
                dismissed -> Unit
                u.state == "done" -> nm.notify(tag(u.runId), NOTIF_ID, buildDone(context, u))
                else -> nm.notify(tag(u.runId), NOTIF_ID, build(context, u))
            }
        }.onFailure { Log.w("LiveProgress", "Could not show the live card", it) }
    }

    private fun openIntent(context: Context, u: Update) = Notifications.openIntent(context, u.url, tag(u.runId).hashCode())

    private fun dismissIntent(context: Context, u: Update) = PendingIntent.getBroadcast(
        context,
        tag(u.runId).hashCode(),
        Intent(context, LiveProgressDismissReceiver::class.java).setAction(ACTION_DISMISSED).putExtra(EXTRA_RUN, u.runId),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    fun build(context: Context, u: Update): Notification {
        if (Build.VERSION.SDK_INT >= 36) {
            // A device build missing part of the Live Update API still gets the plain ongoing card.
            try {
                return buildLive(context, u)
            } catch (e: LinkageError) {
                Log.w("LiveProgress", "Live Update unavailable, using the plain card", e)
            }
        }
        return buildCompat(context, u)
    }

    /** Android 16+: a promotable Live Update (ongoing, titled, not colorized, no custom views, not a group summary). */
    @RequiresApi(36)
    fun buildLive(context: Context, u: Update): Notification {
        val brand = ContextCompat.getColor(context, R.color.brand)
        val b = Notification.Builder(context, Notifications.CH_RUNNING)
            .setSmallIcon(R.drawable.ic_stat_atlas)
            .setColor(brand)
            .setContentTitle(u.title)
            .setContentText(listOf(u.label, u.text).filter { it.isNotBlank() }.joinToString("\n"))
            .setCategory(Notification.CATEGORY_PROGRESS)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openIntent(context, u))
            .setDeleteIntent(dismissIntent(context, u))
            .setTimeoutAfter(STALE_AFTER_MS)
            .addAction(Notification.Action.Builder(null as Icon?, "Open task", openIntent(context, u)).build())
        // Set as extras, as NotificationCompat does: Builder.setRequestPromotedOngoing / setShortCriticalText are missing
        // from the first Android 16 builds (Robolectric's SDK 36 throws NoSuchMethodError), and the extras work on both.
        val extras = Bundle().apply { putBoolean(EXTRA_REQUEST_PROMOTED_ONGOING, true) }
        if (u.steps > 0) extras.putString(EXTRA_SHORT_CRITICAL_TEXT, "${u.step}/${u.steps}")
        b.addExtras(extras)
        if (u.steps > 0) {
            b.setStyle(progressStyle(context, u))
        } else {
            b.setStyle(Notification.BigTextStyle().bigText(listOf(u.label, u.text).filter { it.isNotBlank() }.joinToString("\n")))
        }
        return b.build()
    }

    /** One equal segment per step; the bar fills up to the current step and the Atlas mark sits on it. */
    @RequiresApi(36)
    fun progressStyle(context: Context, u: Update): Notification.ProgressStyle {
        val brand = ContextCompat.getColor(context, R.color.brand)
        val failed = ContextCompat.getColor(context, android.R.color.holo_red_dark)
        val segments = (0 until u.steps).map { i ->
            Notification.ProgressStyle.Segment(SEG).setColor(if (u.segments.getOrNull(i) == 'f') failed else brand)
        }
        val position = if (u.step <= 0) 0 else (u.step - 1) * SEG + SEG / 2
        return Notification.ProgressStyle()
            .setStyledByProgress(true)
            .setProgressSegments(segments)
            .setProgress(if (u.state == "done") u.steps * SEG else position)
            .setProgressTrackerIcon(Icon.createWithResource(context, R.drawable.ic_live_tracker))
    }

    /** Before Android 16: the same card as an ongoing notification with a plain progress bar. */
    private fun buildCompat(context: Context, u: Update): Notification =
        NotificationCompat.Builder(context, Notifications.CH_RUNNING)
            .setSmallIcon(R.drawable.ic_stat_atlas)
            .setColor(ContextCompat.getColor(context, R.color.brand))
            .setContentTitle(u.title)
            .setContentText(listOf(u.label, u.text).filter { it.isNotBlank() }.joinToString(" · "))
            .setStyle(NotificationCompat.BigTextStyle().bigText(listOf(u.label, u.text).filter { it.isNotBlank() }.joinToString("\n")))
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setProgress(u.steps, u.step, u.steps == 0)
            .setContentIntent(openIntent(context, u))
            .setDeleteIntent(dismissIntent(context, u))
            .setTimeoutAfter(STALE_AFTER_MS)
            .addAction(0, "Open task", openIntent(context, u))
            .build()

    /** The run finished: a quiet card you can swipe away, still opening the task's chat. */
    fun buildDone(context: Context, u: Update): Notification =
        NotificationCompat.Builder(context, Notifications.CH_RUNNING)
            .setSmallIcon(R.drawable.ic_stat_atlas)
            .setColor(ContextCompat.getColor(context, R.color.brand))
            .setContentTitle(u.title)
            .setContentText(u.text.ifBlank { "Done" })
            .setStyle(NotificationCompat.BigTextStyle().bigText(u.text.ifBlank { "Done" }))
            .setSubText("Done")
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setContentIntent(openIntent(context, u))
            .addAction(0, "Open task", openIntent(context, u))
            .build()

    internal fun markDismissed(context: Context, runId: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("dismissed:$runId", true).apply()
    }
}

/** You swiped a live card away: it stays away until that run ends. */
class LiveProgressDismissReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != LiveProgress.ACTION_DISMISSED) return
        intent.getStringExtra(LiveProgress.EXTRA_RUN)?.let { LiveProgress.markDismissed(context, it) }
    }
}
