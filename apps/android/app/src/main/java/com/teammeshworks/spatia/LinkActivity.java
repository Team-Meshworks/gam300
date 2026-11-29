package com.teammeshworks.spatia;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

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
        Intent view = new Intent(Intent.ACTION_VIEW, link)
                .addCategory(Intent.CATEGORY_BROWSABLE)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        // Each browser gets the original link by package. Asking Android to resolve the link itself
        // would not work: once this app is approved for Spatia's domain, Android leaves browsers
        // out of the matches for any link on it
        List<String> browsers = browsers();
        Intent target;
        if (browsers.isEmpty()) {
            Log.w(TAG, "No browser to open " + link.getHost());
            return;
        } else if (browsers.size() == 1) {
            target = new Intent(view).setPackage(browsers.get(0));
        } else {
            // No default browser: let the user pick one of them
            List<Intent> others = new ArrayList<>();
            for (String browser : browsers.subList(1, browsers.size())) {
                others.add(new Intent(view).setPackage(browser));
            }
            target = Intent.createChooser(new Intent(view).setPackage(browsers.get(0)), null)
                    .putExtra(Intent.EXTRA_INITIAL_INTENTS, others.toArray(new Intent[0]))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        }
        try {
            startActivity(target);
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "No browser to open " + link.getHost(), e);
        }
    }

    /**
     * The installed browsers other than this app: only the default one if the user has picked one,
     * otherwise all of them. A link on a host no app claims stands in for a Spatia link; it
     * resolves to the default browser, or to Android's resolver (never one of the matches) when
     * there is no default.
     */
    private List<String> browsers() {
        PackageManager packages = getPackageManager();
        Intent probe = new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com/"))
                .addCategory(Intent.CATEGORY_BROWSABLE);
        Set<String> all = new LinkedHashSet<>();
        for (ResolveInfo handler : packages.queryIntentActivities(probe, PackageManager.MATCH_DEFAULT_ONLY)) {
            if (handler.activityInfo != null && !handler.activityInfo.packageName.equals(getPackageName())) {
                all.add(handler.activityInfo.packageName);
            }
        }
        ResolveInfo preferred = packages.resolveActivity(probe, PackageManager.MATCH_DEFAULT_ONLY);
        if (preferred != null && preferred.activityInfo != null
                && all.contains(preferred.activityInfo.packageName)) {
            return Collections.singletonList(preferred.activityInfo.packageName);
        }
        return new ArrayList<>(all);
    }
}
