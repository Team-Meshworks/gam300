package com.teammeshworks.spatia;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class SiteOriginTest {
    private static final String PRODUCTION = "https://team32.dp-ext8.com";
    private static final String DEVELOPMENT = "https://team32.dp-ext8.com:8443";

    @Test
    public void productionOwnsOnlyPortlessLinks() {
        assertTrue(SiteOrigin.matches("https://team32.dp-ext8.com/p/abc", PRODUCTION));
        assertTrue(SiteOrigin.matches("https://TEAM32.dp-ext8.com:443/p/abc", PRODUCTION));
        assertFalse(SiteOrigin.matches("https://team32.dp-ext8.com:8443/p/abc", PRODUCTION));
    }

    @Test
    public void developmentOwnsOnlyItsPort() {
        assertTrue(SiteOrigin.matches("https://team32.dp-ext8.com:8443/p/abc", DEVELOPMENT));
        assertFalse(SiteOrigin.matches("https://team32.dp-ext8.com/p/abc", DEVELOPMENT));
        assertFalse(SiteOrigin.matches("https://team32.dp-ext8.com:9443/p/abc", DEVELOPMENT));
    }

    @Test
    public void rejectsOtherSchemesHostsAndJunk() {
        assertFalse(SiteOrigin.matches("http://team32.dp-ext8.com/p/abc", PRODUCTION));
        assertFalse(SiteOrigin.matches("https://evil.example/p/abc", PRODUCTION));
        assertFalse(SiteOrigin.matches("https://team32.dp-ext8.com.evil.example/", PRODUCTION));
        assertFalse(SiteOrigin.matches("not a url", PRODUCTION));
        assertFalse(SiteOrigin.matches("https:///p/abc", PRODUCTION));
    }
}
