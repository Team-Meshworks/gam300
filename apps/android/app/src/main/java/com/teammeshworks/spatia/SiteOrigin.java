package com.teammeshworks.spatia;

import java.net.URI;
import java.util.Locale;

/** Decides whether a link belongs to the site this flavor opens. */
final class SiteOrigin {
    private SiteOrigin() {}

    /**
     * Whether {@code link} has the same https origin as {@code site} (scheme, host and effective
     * port, so {@code https://host/} and {@code https://host:443/} match but {@code :8443} does not).
     */
    static boolean matches(String link, String site) {
        try {
            URI a = new URI(link);
            URI b = new URI(site);
            return "https".equalsIgnoreCase(a.getScheme())
                    && "https".equalsIgnoreCase(b.getScheme())
                    && a.getHost() != null
                    && a.getHost().toLowerCase(Locale.ROOT).equals(b.getHost().toLowerCase(Locale.ROOT))
                    && port(a) == port(b);
        } catch (Exception e) {
            return false;
        }
    }

    private static int port(URI uri) {
        return uri.getPort() == -1 ? 443 : uri.getPort();
    }
}
