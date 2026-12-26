package fi.kanalisto.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.MediaController;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import android.widget.VideoView;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Kanalisto — device-local IPTV playlist accelerator (Android MVP).
 * Bring-your-own-playlist: no channels included, no video proxying.
 * Sample catalogue is fake (example.com). Credentials are never stored;
 * they are injected only when generating a playlist / playing.
 */
public class MainActivity extends Activity {

    static final int BG = Color.parseColor("#0B1220");
    static final int CARD = Color.parseColor("#131C2E");
    static final int TEXT = Color.parseColor("#E5EDF7");
    static final int MUTED = Color.parseColor("#94A3B8");
    static final int ACCENT = Color.parseColor("#22D3EE");

    static class Channel {
        String name, group, urlTemplate, tvgId;
        Channel(String n, String g, String u, String id) { name = n; group = g; urlTemplate = u; tvgId = id; }
    }

    final List<Channel> catalogue = new ArrayList<>();
    final List<Channel> filtered = new ArrayList<>();
    String activeGroup = "All";
    String query = "";

    FrameLayout content;
    LinearLayout appTab, playlistTab, pricingTab;
    Button tabApp, tabPlaylist, tabPricing;
    TextView stats;
    ArrayAdapter<String> adapter;
    EditText userField, passField, apiField, importField;
    TextView playlistStatus;

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        seedSample();
        buildUi();
        applyFilter();
    }

    // ---------- sample data (fake) ----------
    void seedSample() {
        String[][] bases = {
            {"Finland", "Finland One|Finland Two|Finland Three|Finland Four|Finland Five|Finland Six|Finland Seven|Finland Eight|Finland Nine|Finland Ten"},
            {"Sports", "Stadium Sports|Sports One|Sports Two|Sports Three|Nordic Sports|Stadium|Matchday|Grand Prix TV|Ice Hockey Live|Football Central"},
            {"Movies", "Cinema One|Action Films|Drama House|Comedy Club|Thriller Night|Sci-Fi Zone|Classic Movies|Family Films|Nordic Noir|Blockbuster"},
            {"News", "Continental News|World Today|Nordic News|Business Wire|Weather Now|City Report|Global Desk|Morning Brief|Evening Journal|Live Wire"},
            {"Kids", "Kids World|Cartoon Corner|Junior TV|Story Time|Play Zone|Animal Friends|Space Kids|Music Junior|Adventure Club|Bedtime Tales"},
        };
        String[] suffix = {"", " HD", " 2", " Plus"};
        for (String[] g : bases) {
            for (String base : g[1].split("\\|")) {
                for (String s : suffix) {
                    String name = base + s;
                    String slug = fold(name).replaceAll("[^a-z0-9]+", "-");
                    catalogue.add(new Channel(name, g[0],
                        "https://example.com/live/{username}/{password}/" + slug + ".m3u8", slug + ".fake"));
                }
            }
        }
    }

    static String fold(String s) {
        return Normalizer.normalize(s.toLowerCase(Locale.ROOT), Normalizer.Form.NFD)
                .replaceAll("\\p{M}", "");
    }

    // ---------- UI ----------
    int dp(int v) { return (int) (v * getResources().getDisplayMetrics().density); }

    TextView label(String t, int sp, int color, boolean bold) {
        TextView tv = new TextView(this);
        tv.setText(t); tv.setTextSize(sp); tv.setTextColor(color);
        if (bold) tv.setTypeface(tv.getTypeface(), android.graphics.Typeface.BOLD);
        return tv;
    }

    EditText input(String hint, boolean password) {
        EditText e = new EditText(this);
        e.setHint(hint); e.setHintTextColor(MUTED); e.setTextColor(TEXT);
        e.setBackgroundColor(CARD); e.setPadding(dp(12), dp(10), dp(12), dp(10));
        e.setSingleLine(true);
        if (password) e.setInputType(android.text.InputType.TYPE_CLASS_TEXT
                | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, dp(6), 0, dp(6));
        e.setLayoutParams(lp);
        return e;
    }

    Button button(String t) {
        Button b = new Button(this);
        b.setText(t); b.setTextColor(BG); b.setBackgroundColor(ACCENT);
        b.setAllCaps(false);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, dp(6), 0, dp(6));
        b.setLayoutParams(lp);
        return b;
    }

    void buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BG);

        TextView header = label("Kanalisto", 22, TEXT, true);
        header.setPadding(dp(16), dp(14), dp(16), dp(2));
        root.addView(header);
        TextView sub = label("Your playlist, loading in seconds. Bring your own — no channels included.", 12, MUTED, false);
        sub.setPadding(dp(16), 0, dp(16), dp(8));
        root.addView(sub);

        content = new FrameLayout(this);
        root.addView(content, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        appTab = buildAppTab();
        playlistTab = buildPlaylistTab();
        pricingTab = buildPricingTab();
        content.addView(appTab); content.addView(playlistTab); content.addView(pricingTab);

        LinearLayout tabs = new LinearLayout(this);
        tabs.setOrientation(LinearLayout.HORIZONTAL);
        tabs.setBackgroundColor(CARD);
        tabApp = tabButton("App"); tabPlaylist = tabButton("TV"); tabPricing = tabButton("Pricing");
        tabs.addView(tabApp); tabs.addView(tabPlaylist); tabs.addView(tabPricing);
        tabApp.setOnClickListener(v -> showTab(0));
        tabPlaylist.setOnClickListener(v -> showTab(1));
        tabPricing.setOnClickListener(v -> showTab(2));
        root.addView(tabs);

        setContentView(root);
        showTab(0);
    }

    Button tabButton(String t) {
        Button b = new Button(this);
        b.setText(t); b.setAllCaps(false); b.setBackgroundColor(Color.TRANSPARENT);
        b.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        return b;
    }

    void showTab(int i) {
        appTab.setVisibility(i == 0 ? View.VISIBLE : View.GONE);
        playlistTab.setVisibility(i == 1 ? View.VISIBLE : View.GONE);
        pricingTab.setVisibility(i == 2 ? View.VISIBLE : View.GONE);
        tabApp.setTextColor(i == 0 ? ACCENT : MUTED);
        tabPlaylist.setTextColor(i == 1 ? ACCENT : MUTED);
        tabPricing.setTextColor(i == 2 ? ACCENT : MUTED);
    }

    LinearLayout buildAppTab() {
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        l.setPadding(dp(16), dp(4), dp(16), dp(8));

        EditText search = input("Search channels…", false);
        search.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
            public void onTextChanged(CharSequence s, int a, int b, int c) { query = s.toString(); applyFilter(); }
            public void afterTextChanged(Editable s) {}
        });
        l.addView(search);

        HorizontalScrollView hsv = new HorizontalScrollView(this);
        hsv.setHorizontalScrollBarEnabled(false);
        LinearLayout chips = new LinearLayout(this);
        chips.setOrientation(LinearLayout.HORIZONTAL);
        String[] groups = {"All", "Finland", "Sports", "Movies", "News", "Kids"};
        for (String g : groups) {
            Button chip = new Button(this);
            chip.setText(g); chip.setAllCaps(false);
            chip.setTextColor(TEXT); chip.setBackgroundColor(CARD);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.setMargins(0, dp(4), dp(8), dp(4));
            chip.setLayoutParams(lp);
            chip.setOnClickListener(v -> { activeGroup = g; applyFilter(); });
            chips.addView(chip);
        }
        hsv.addView(chips);
        l.addView(hsv);

        stats = label("", 12, MUTED, false);
        stats.setPadding(0, dp(6), 0, dp(6));
        l.addView(stats);

        ListView list = new ListView(this);
        list.setDividerHeight(dp(1));
        adapter = new ArrayAdapter<String>(this, android.R.layout.simple_list_item_2,
                android.R.id.text1, new ArrayList<>()) {
            @Override public View getView(int pos, View convert, ViewGroup parent) {
                View v = super.getView(pos, convert, parent);
                TextView t1 = v.findViewById(android.R.id.text1);
                TextView t2 = v.findViewById(android.R.id.text2);
                Channel c = filtered.get(pos);
                t1.setText(c.name); t1.setTextColor(TEXT); t1.setTextSize(16);
                t2.setText(c.group); t2.setTextColor(MUTED); t2.setTextSize(12);
                v.setBackgroundColor(BG);
                return v;
            }
        };
        list.setAdapter(adapter);
        list.setOnItemClickListener((p, v, pos, id) -> playChannel(filtered.get(pos)));
        l.addView(list, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return l;
    }

    void applyFilter() {
        long t0 = System.nanoTime();
        String q = fold(query.trim());
        filtered.clear();
        for (Channel c : catalogue) {
            if (!activeGroup.equals("All") && !c.group.equals(activeGroup)) continue;
            if (!q.isEmpty() && !fold(c.name).contains(q)) continue;
            filtered.add(c);
        }
        double ms = (System.nanoTime() - t0) / 1_000_000.0;
        if (adapter != null) {
            adapter.clear();
            for (Channel c : filtered) adapter.add(c.name);
            adapter.notifyDataSetChanged();
        }
        if (stats != null) stats.setText(String.format(Locale.US,
                "%d of %d channels · search %.2f ms · %s", filtered.size(), catalogue.size(), ms,
                catalogue.size() == 200 ? "sample catalogue (fake streams)" : "your catalogue"));
    }

    void playChannel(Channel c) {
        String url = inject(c.urlTemplate);
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        l.setBackgroundColor(BG);
        l.setPadding(dp(16), dp(16), dp(16), dp(16));
        Button back = button("← Back");
        back.setOnClickListener(v -> buildUiKeepState());
        l.addView(back);
        l.addView(label(c.name, 20, TEXT, true));
        l.addView(label(c.group + " · streams direct from your provider, never proxied", 12, MUTED, false));

        VideoView vv = new VideoView(this);
        vv.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(220)));
        MediaController mc = new MediaController(this);
        mc.setAnchorView(vv);
        vv.setMediaController(mc);
        vv.setVideoURI(Uri.parse(url));
        vv.setOnErrorListener((mp, what, extra) -> {
            Toast.makeText(this, "Stream did not play. Sample channels are fake — import your own playlist.",
                    Toast.LENGTH_LONG).show();
            return true;
        });
        l.addView(vv);
        Button external = button("Open in external player");
        external.setOnClickListener(v -> {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(Uri.parse(url), "video/*");
                startActivity(i);
            } catch (Exception e) {
                Toast.makeText(this, "No external player found", Toast.LENGTH_SHORT).show();
            }
        });
        l.addView(external);
        setContentView(l);
        vv.start();
    }

    void buildUiKeepState() { buildUi(); applyFilter(); }

    LinearLayout buildPlaylistTab() {
        ScrollView sv = new ScrollView(this);
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        l.setPadding(dp(16), dp(8), dp(16), dp(16));

        // Phone-first TV onboarding: sign in -> pair code -> add playlist.
        // Server URL is baked in (TvCompanion.DEFAULT_API_BASE); no typing it.
        SharedPreferences companionPrefs = getSharedPreferences("kanalisto", MODE_PRIVATE);
        TvCompanion companion = new TvCompanion(
                companionPrefs.getString("apiBase", ""),
                companionPrefs.getString("sessionToken", ""),
                companionPrefs.getString("pairedDeviceId", ""));
        l.addView(label("Set up your TV", 18, TEXT, true));
        l.addView(label("Your TV shows a code. Sign in here, enter the code, add your playlist — nothing to type on the TV. Your provider login is encrypted to your TV only.", 12, MUTED, false));
        EditText emailField = input("Email", false);
        EditText accountPassField = input("Kanalisto password (10+ characters)", true);
        l.addView(emailField); l.addView(accountPassField);
        Button loginBtn = button("Sign in");
        Button registerBtn = button("Create account");
        l.addView(loginBtn); l.addView(registerBtn);
        EditText pairCodeField = input("Code from TV (6 characters)", false);
        l.addView(pairCodeField);
        Button pairBtn = button("Pair TV");
        l.addView(pairBtn);
        EditText tvM3uField = input("Paste M3U URL — downloaded natively on this phone", false);
        l.addView(tvM3uField);
        Button sendToTvBtn = button("Download here + send to TV");
        l.addView(sendToTvBtn);
        TextView companionStatus = label(
                companion.paired() ? "TV paired. Add your playlist above."
                : companion.signedIn() ? "Signed in. Enter the code from your TV."
                : "Sign in to pair your TV.", 12, MUTED, false);
        l.addView(companionStatus);
        TvCompanion.Status companionUiStatus = text -> runOnUiThread(() -> companionStatus.setText(text));
        java.util.function.BiConsumer<String, Boolean> doLogin = (unused, register) -> new Thread(() -> {
            try {
                String email = companion.login(emailField.getText().toString().trim(),
                        accountPassField.getText().toString(), register, companionUiStatus);
                companionPrefs.edit().putString("sessionToken", companion.sessionToken()).apply();
                runOnUiThread(() -> companionStatus.setText("Signed in as " + email + ". Enter the code from your TV."));
            } catch (Exception e) {
                runOnUiThread(() -> companionStatus.setText(e.getMessage()));
            }
        }).start();
        loginBtn.setOnClickListener(v -> doLogin.accept("", false));
        registerBtn.setOnClickListener(v -> doLogin.accept("", true));
        pairBtn.setOnClickListener(v -> new Thread(() -> {
            try {
                String tvName = companion.claimPairing(pairCodeField.getText().toString(), companionUiStatus);
                companionPrefs.edit().putString("pairedDeviceId", companion.deviceId()).apply();
                runOnUiThread(() -> companionStatus.setText(tvName + " paired. Now add your playlist above."));
            } catch (Exception e) {
                runOnUiThread(() -> companionStatus.setText(e.getMessage()));
            }
        }).start());
        sendToTvBtn.setOnClickListener(v -> new Thread(() -> {
            try {
                int count = companion.addPlaylistFromUrl(
                        tvM3uField.getText().toString().trim(), companionUiStatus);
                runOnUiThread(() -> {
                    tvM3uField.setText("");
                    companionStatus.setText("Sent " + count + " channels. Your TV is loading them now.");
                });
            } catch (Exception e) {
                runOnUiThread(() -> companionStatus.setText("Failed: " + e.getMessage()));
            }
        }).start());

        l.addView(label("On this phone only", 18, TEXT, true));
        l.addView(label("Import your playlist", 18, TEXT, true));
        l.addView(label("Paste your M3U URL. Credentials in stream URLs are stripped to placeholders and never stored.", 12, MUTED, false));
        importField = input("https://provider.example/get.php?username=…&password=…&type=m3u", false);
        l.addView(importField);
        Button importBtn = button("Import M3U");
        importBtn.setOnClickListener(v -> importM3u(importField.getText().toString().trim()));
        l.addView(importBtn);

        l.addView(label("Your credentials (injected only at play/generate, never saved)", 14, TEXT, true));
        userField = input("Username", false);
        passField = input("Password", true);
        l.addView(userField); l.addView(passField);

        l.addView(label("Filtered playlist for your TV", 18, TEXT, true));
        l.addView(label("Generates a small .m3u from your current App-tab search/group — paste it into Smart IPTV / IBO / SS IPTV.", 12, MUTED, false));
        Button gen = button("Generate filtered .m3u");
        gen.setOnClickListener(v -> sharePlaylist());
        l.addView(gen);
        Button copy = button("Copy filtered .m3u");
        copy.setOnClickListener(v -> {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newPlainText("kanalisto.m3u", generateM3u()));
            Toast.makeText(this, "Copied " + filtered.size() + " channels", Toast.LENGTH_SHORT).show();
        });
        l.addView(copy);

        l.addView(label("Advanced", 18, TEXT, true));
        l.addView(label("Server is built in — nothing to set up. Override below is for development only; leave empty.", 12, MUTED, false));
        SharedPreferences prefs = getSharedPreferences("kanalisto", MODE_PRIVATE);
        apiField = input("Built-in server", false);
        apiField.setText(prefs.getString("apiBase", ""));
        l.addView(apiField);
        Button saveApi = button("Save override");
        saveApi.setOnClickListener(v -> {
            prefs.edit().putString("apiBase", apiField.getText().toString().trim()).apply();
            Toast.makeText(this, "Saved", Toast.LENGTH_SHORT).show();
        });
        l.addView(saveApi);

        playlistStatus = label("", 12, MUTED, false);
        l.addView(playlistStatus);
        sv.addView(l);
        LinearLayout wrap = new LinearLayout(this);
        wrap.setOrientation(LinearLayout.VERTICAL);
        wrap.addView(sv);
        return wrap;
    }

    LinearLayout buildPricingTab() {
        ScrollView sv = new ScrollView(this);
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        l.setPadding(dp(16), dp(8), dp(16), dp(16));
        l.addView(label("Pricing (planned)", 20, TEXT, true));
        l.addView(label("Free tester period, then:", 14, MUTED, false));
        l.addView(label("€7.99 / year", 26, ACCENT, true));
        l.addView(label("Annual-only · all your screens · 7-day free trial", 18, TEXT, true));
        l.addView(label("\nWhat you pay for: speed. TV-local catalogue cache, instant search, encrypted phone sync for Samsung/LG TVs. Zero catalogue metadata on our backend.\n\nWhat you don't: channels. Kanalisto includes no channels and never proxies video — bring your own playlist/subscription, streams go provider → your TV directly.\n\nYour credentials stay yours: never stored by Kanalisto, injected only on your TV when you play.", 14, MUTED, false));
        sv.addView(l);
        LinearLayout wrap = new LinearLayout(this);
        wrap.setOrientation(LinearLayout.VERTICAL);
        wrap.addView(sv);
        return wrap;
    }

    // ---------- playlist logic ----------
    String inject(String template) {
        String u = userField != null ? userField.getText().toString() : "";
        String p = passField != null ? passField.getText().toString() : "";
        return template.replace("{username}", u.isEmpty() ? "{username}" : u)
                       .replace("{password}", p.isEmpty() ? "{password}" : p);
    }

    String generateM3u() {
        StringBuilder sb = new StringBuilder("#EXTM3U\n");
        for (Channel c : filtered) {
            sb.append("#EXTINF:-1 tvg-id=\"").append(c.tvgId)
              .append("\" group-title=\"").append(c.group).append("\",")
              .append(c.name).append("\n")
              .append(inject(c.urlTemplate)).append("\n");
        }
        return sb.toString();
    }

    void sharePlaylist() {
        Intent i = new Intent(Intent.ACTION_SEND);
        i.setType("text/plain");
        i.putExtra(Intent.EXTRA_SUBJECT, "kanalisto.m3u");
        i.putExtra(Intent.EXTRA_TEXT, generateM3u());
        startActivity(Intent.createChooser(i, "Share filtered playlist"));
    }

    /** Delegates to CredentialTemplates (single-responsibility extraction). */
    static String templatize(String url) { return CredentialTemplates.templatize(url); }

    void importM3u(String urlStr) {
        if (urlStr.isEmpty()) { Toast.makeText(this, "Paste an M3U URL first", Toast.LENGTH_SHORT).show(); return; }
        playlistStatus.setText("Importing…");
        new Thread(() -> {
            try {
                HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
                conn.setConnectTimeout(15000); conn.setReadTimeout(30000);
                conn.setRequestProperty("User-Agent", "Kanalisto/0.1");
                List<Channel> parsed = new ArrayList<>();
                Set<String> seen = new LinkedHashSet<>();
                try (BufferedReader br = new BufferedReader(new InputStreamReader(
                        conn.getInputStream(), StandardCharsets.UTF_8))) {
                    String line, name = null, group = "Imported", id = "";
                    while ((line = br.readLine()) != null) {
                        line = line.trim();
                        if (line.startsWith("#EXTINF")) {
                            int comma = line.lastIndexOf(',');
                            name = comma >= 0 ? line.substring(comma + 1).trim() : "Channel";
                            group = attr(line, "group-title", "Imported");
                            id = attr(line, "tvg-id", "");
                        } else if (!line.isEmpty() && !line.startsWith("#") && name != null) {
                            String key = id.isEmpty() ? name + "|" + group : id;
                            if (seen.add(key)) parsed.add(new Channel(name, group, templatize(line), id));
                            name = null;
                        }
                    }
                }
                runOnUiThread(() -> {
                    if (parsed.isEmpty()) {
                        playlistStatus.setText("No channels found in that playlist.");
                    } else {
                        catalogue.clear(); catalogue.addAll(parsed);
                        activeGroup = "All"; query = "";
                        applyFilter();
                        playlistStatus.setText("Imported " + parsed.size()
                                + " channels. Credentials stripped, never stored.");
                        Toast.makeText(this, "Imported " + parsed.size() + " channels", Toast.LENGTH_LONG).show();
                        showTab(0);
                    }
                });
            } catch (Exception e) {
                runOnUiThread(() -> playlistStatus.setText("Import failed: " + e.getMessage()));
            }
        }).start();
    }

    static String attr(String line, String key, String fallback) {
        Matcher m = Pattern.compile(key + "=\"([^\"]*)\"").matcher(line);
        return m.find() ? m.group(1) : fallback;
    }
}
