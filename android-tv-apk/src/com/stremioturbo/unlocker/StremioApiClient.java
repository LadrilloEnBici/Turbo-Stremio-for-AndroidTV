package com.stremioturbo.unlocker;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;

public class StremioApiClient {

    public static final String DEFAULT_BASE_URL = "http://127.0.0.1:11470";

    public static class SettingsSnapshot {
        public String serverVersion = "";
        public int btMaxConnections = -1;
        public long btDownloadSpeedSoftLimit = -1;
        public long btDownloadSpeedHardLimit = -1;
        public int btMinPeersForStable = -1;
        public int btHandshakeTimeout = -1;
        public int btRequestTimeout = -1;
        public long cacheSize = -1;

        public String softLimitMBpsStr() {
            if (btDownloadSpeedSoftLimit < 0) return "--";
            if (btDownloadSpeedSoftLimit == 0) return "Sin tope (0)";
            return String.format("%.1f MB/s", btDownloadSpeedSoftLimit / 1048576.0);
        }

        public String hardLimitMBpsStr() {
            if (btDownloadSpeedHardLimit < 0) return "--";
            if (btDownloadSpeedHardLimit == 0) return "Sin tope (0)";
            double mbps = (btDownloadSpeedHardLimit * 8.0) / 1000000.0;
            return String.format("%.1f MB/s (%.0f Mbps)", btDownloadSpeedHardLimit / 1048576.0, mbps);
        }

        public String cacheSizeGBStr() {
            if (cacheSize < 0) return "--";
            if (cacheSize == 0) return "Sin cache (0 GB)";
            return String.format("%.1f GB", cacheSize / 1073741824.0);
        }

        public boolean matchesTarget(int targetConns, long targetSoft, long targetHard) {
            return btMaxConnections == targetConns
                    && btDownloadSpeedSoftLimit == targetSoft
                    && btDownloadSpeedHardLimit == targetHard;
        }
    }

    public static class LiveStats {
        public int activeTorrents = 0;
        public double downloadMBps = 0.0;
        public int connectedPeers = 0;
        public int swarmPeers = 0;
        public String streamName = "";
    }

    public static SettingsSnapshot fetchSettings(String baseUrl) throws Exception {
        String urlStr = trimTrailingSlash(baseUrl) + "/settings";
        String body = httpGet(urlStr, 2500, 3500);
        JSONObject root = new JSONObject(body);
        JSONObject vals = root.has("values") && root.optJSONObject("values") != null
                ? root.getJSONObject("values")
                : root;

        SettingsSnapshot snap = new SettingsSnapshot();
        snap.serverVersion = vals.optString("serverVersion", root.optString("serverVersion", ""));
        snap.btMaxConnections = vals.optInt("btMaxConnections", -1);
        snap.btDownloadSpeedSoftLimit = vals.optLong("btDownloadSpeedSoftLimit", -1);
        snap.btDownloadSpeedHardLimit = vals.optLong("btDownloadSpeedHardLimit", -1);
        snap.btMinPeersForStable = vals.optInt("btMinPeersForStable", -1);
        snap.btHandshakeTimeout = vals.optInt("btHandshakeTimeout", -1);
        snap.btRequestTimeout = vals.optInt("btRequestTimeout", -1);
        snap.cacheSize = vals.optLong("cacheSize", -1);
        return snap;
    }

    public static LiveStats fetchLiveStats(String baseUrl) {
        LiveStats st = new LiveStats();
        try {
            String body = httpGet(trimTrailingSlash(baseUrl) + "/stats.json", 1500, 2000);
            JSONObject root = new JSONObject(body);
            Iterator<String> keys = root.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                JSONObject item = root.optJSONObject(k);
                if (item == null) continue;
                st.activeTorrents++;
                double spd = item.optDouble("downloadSpeed", 0.0) / 1048576.0;
                st.downloadMBps += spd;
                st.connectedPeers += item.optInt("peers", 0);
                st.swarmPeers += item.optInt("queued", 0) + item.optInt("peers", 0);
                if (st.streamName.isEmpty()) {
                    st.streamName = item.optString("name", "");
                }
            }
        } catch (Exception ignored) {
        }
        return st;
    }

    public static SettingsSnapshot applySettings(
            String baseUrl,
            int maxConnections,
            long softLimitBytes,
            long hardLimitBytes,
            int minPeers,
            int handshakeTimeout,
            int requestTimeout,
            long cacheSizeBytes
    ) throws Exception {
        String urlStr = trimTrailingSlash(baseUrl) + "/settings";
        JSONObject payload = new JSONObject();
        payload.put("btMaxConnections", maxConnections);
        payload.put("btDownloadSpeedSoftLimit", softLimitBytes);
        payload.put("btDownloadSpeedHardLimit", hardLimitBytes);
        payload.put("btMinPeersForStable", minPeers);
        payload.put("btHandshakeTimeout", handshakeTimeout);
        payload.put("btRequestTimeout", requestTimeout);
        if (cacheSizeBytes >= 0) {
            payload.put("cacheSize", cacheSizeBytes);
        }

        byte[] data = payload.toString().getBytes(StandardCharsets.UTF_8);
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(3000);
            conn.setReadTimeout(4500);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setFixedLengthStreamingMode(data.length);

            OutputStream os = conn.getOutputStream();
            os.write(data);
            os.flush();
            os.close();

            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                String err = "";
                try {
                    if (conn.getErrorStream() != null) err = readStream(conn.getErrorStream());
                } catch (Exception ignored) {}
                throw new Exception("HTTP " + code + (err.isEmpty() ? "" : ": " + err));
            }
            try {
                readStream(conn.getInputStream());
            } catch (Exception ignored) {}
        } finally {
            if (conn != null) conn.disconnect();
        }

        return fetchSettings(baseUrl);
    }

    private static String httpGet(String urlStr, int connectMs, int readMs) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(connectMs);
            conn.setReadTimeout(readMs);
            conn.setRequestProperty("Accept", "application/json");

            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new Exception("HTTP " + code);
            }
            return readStream(conn.getInputStream());
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String readStream(InputStream is) throws Exception {
        if (is == null) return "";
        BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        String line;
        while ((line = br.readLine()) != null) {
            sb.append(line);
        }
        br.close();
        return sb.toString();
    }

    private static String trimTrailingSlash(String u) {
        if (u == null || u.isEmpty()) return DEFAULT_BASE_URL;
        return u.endsWith("/") ? u.substring(0, u.length() - 1) : u;
    }
}
