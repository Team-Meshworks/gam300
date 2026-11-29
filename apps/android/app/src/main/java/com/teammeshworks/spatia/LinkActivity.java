package com.teammeshworks.spatia;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;

import com.google.androidbrowserhelper.trusted.LauncherActivity;

/**
 * Receives Spatia links. Android matches a filter without a port to every port on the host, so the
 * production filter also catches development links on :8443. Links for this flavor's site open in
 * the app; any other link goes to a browser, so each flavor only ever shows its own site.
 */
public class LinkActivity extends Activity {
    private static final String TAG = "SpatiaLinks";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Uri link = getIntent().getData();
        if (link != null && SiteOrigin.matches(link.toString(), BuildConfig.SITE_ORIGIN)) {
            startActivity(new Intent(getIntent()).setClass(this, LauncherActivity.class));
        } else if (link != null) {
            openInBrowser(link);
        }
        finish();
    }

    private void openInBrowser(Uri link) {
        // The selector makes Android pick an app that declares itself a browser, which this app
        // does not, so the link cannot come straight back here
        Intent view = new Intent(Intent.ACTION_VIEW, link)
                .addCategory(Intent.CATEGORY_BROWSABLE)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        view.setSelector(Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER));
        try {
            startActivity(view);
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "No browser to open " + link.getHost(), e);
        }
    }
}
