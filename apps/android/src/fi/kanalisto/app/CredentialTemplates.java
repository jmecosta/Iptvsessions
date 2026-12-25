package fi.kanalisto.app;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Single responsibility: credential-free stream URL templating.
 * Strips playlist credentials to {username}/{password} placeholders so they
 * are never stored or sent to the Kanalisto backend. See AGENTS.md (SOLID).
 */
final class CredentialTemplates {

    private CredentialTemplates() {}

    static String templatize(String url) {
        String u = url;
        u = u.replaceAll("(?i)([?&](?:username|user)=)[^&]+", "$1{username}");
        u = u.replaceAll("(?i)([?&](?:password|pass)=)[^&]+", "$1{password}");
        u = u.replaceAll("^(https?://)[^/@:]+:[^/@]+@", "$1{username}:{password}@");
        // Xtream style /live/<user>/<pass>/, /movie/<user>/<pass>/, /series/<user>/<pass>/
        Matcher m = Pattern.compile("^(https?://[^/]+/(?:live|movie|series)/)[^/]+/[^/]+(/.*)$").matcher(u);
        if (m.matches()) u = m.group(1) + "{username}/{password}" + m.group(2);
        return u;
    }
}
