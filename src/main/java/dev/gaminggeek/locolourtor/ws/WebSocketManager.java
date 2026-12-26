package dev.gaminggeek.locolourtor.ws;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.net.http.WebSocketHandshakeException;
import java.nio.ByteBuffer;
import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.google.gson.Gson;
import com.google.gson.JsonObject;

import dev.gaminggeek.locolourtor.api.ColourSyncClient;
import dev.gaminggeek.locolourtor.auth.AuthSession;
import dev.gaminggeek.locolourtor.cache.ColourCache;

public final class WebSocketManager implements WebSocket.Listener {

    private static final Logger LOGGER = LoggerFactory.getLogger("locolourtor");
    private static final Gson GSON = new Gson();
    private static final Duration TIMEOUT = Duration.ofSeconds(10);
    private static final long PING_INTERVAL_SECONDS = 30;
    private static final long PONG_TIMEOUT_SECONDS = 10;
    public static final WebSocketManager INSTANCE = new WebSocketManager();
    private final HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(TIMEOUT)
            .build();
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "Locolourtor-WS");
        t.setDaemon(true);
        return t;
    });
    private final StringBuilder messageBuffer = new StringBuilder();
    private final AtomicBoolean isWorldActive = new AtomicBoolean(false);
    private WebSocket webSocket = null;
    private boolean isConnecting = false;
    private int reconnectAttempts = 0;
    private ScheduledFuture<?> pingTask = null;
    private ScheduledFuture<?> pongTimeoutTask = null;
    private ScheduledFuture<?> reconnectTask = null;

    private WebSocketManager() {
    }

    public synchronized void connect() {
        isWorldActive.set(true);
        if (webSocket != null || isConnecting)
            return;

        cancelReconnectTask();
        isConnecting = true;

        String wsUrl = AuthSession.API_BASE
                .replace("https://", "wss://") + "/ws";

        LOGGER.debug("[Locolourtor] Connecting to real-time sync socket: {}", wsUrl);

        var wsBuilder = httpClient.newWebSocketBuilder()
                .connectTimeout(TIMEOUT);
        String token = AuthSession.get().getToken();
        if (token != null && !token.isEmpty()) {
            wsBuilder.header("Authorization", "Bearer " + token);
        }

        wsBuilder
                .buildAsync(URI.create(wsUrl), this)
                .whenComplete((ws, error) -> {
                    boolean closeImmediately = false;
                    synchronized (this) {
                        isConnecting = false;
                        if (error != null) {
                            Long retryAfterSec = extractRateLimitRetryAfter(error);
                            if (retryAfterSec != null) {
                                LOGGER.warn("[Locolourtor] WS connection rate-limited; retrying in {}s.",
                                        retryAfterSec);
                            } else {
                                LOGGER.debug("[Locolourtor] WS connect error: {}", error.getMessage());
                            }
                            if (isWorldActive.get()) {
                                scheduleReconnect(retryAfterSec);
                            }
                            return;
                        }
                        if (!isWorldActive.get()) {
                            closeImmediately = true;
                        } else {
                            this.webSocket = ws;
                            this.reconnectAttempts = 0;
                            startHeartbeat(ws);
                        }
                    }

                    if (closeImmediately) {
                        try {
                            ws.sendClose(WebSocket.NORMAL_CLOSURE, "World disconnect");
                        } catch (Exception ignored) {
                        }
                        return;
                    }

                    LOGGER.info("[Locolourtor] Connected to real-time sync socket.");
                });
    }

    public void disconnect() {
        WebSocket socketToClose;
        synchronized (this) {
            isWorldActive.set(false);
            stopHeartbeat();
            cancelReconnectTask();
            socketToClose = this.webSocket;
            this.webSocket = null;
        }
        if (socketToClose != null) {
            try {
                socketToClose.sendClose(WebSocket.NORMAL_CLOSURE, "World disconnect");
            } catch (Exception ignored) {
            }
        }
    }

    @Override
    public void onOpen(WebSocket webSocket) {
        messageBuffer.setLength(0);
        webSocket.request(1);
    }

    @Override
    public CompletionStage<?> onText(WebSocket webSocket, CharSequence data, boolean last) {
        messageBuffer.append(data);

        if (last) {
            String fullMessage = messageBuffer.toString();
            messageBuffer.setLength(0);
            handleIncomingMessage(fullMessage);
        }

        webSocket.request(1);
        return null;
    }

    @Override
    public CompletionStage<?> onPong(WebSocket webSocket, ByteBuffer message) {
        synchronized (this) {
            if (this.webSocket == webSocket) {
                cancelPongTimeout();
            }
        }
        LOGGER.trace("[Locolourtor] Received WS pong.");
        webSocket.request(1);
        return null;
    }

    @Override
    public CompletionStage<?> onClose(WebSocket webSocket, int statusCode, String reason) {
        LOGGER.debug("[Locolourtor] WS closed: {} ({})", reason, statusCode);
        boolean shouldReconnect;
        synchronized (this) {
            if (this.webSocket != webSocket) {
                return null;
            }
            this.webSocket = null;
            stopHeartbeat();
            shouldReconnect = isWorldActive.get();
        }
        if (shouldReconnect) {
            scheduleReconnect();
        }
        return null;
    }

    @Override
    public void onError(WebSocket webSocket, Throwable error) {
        LOGGER.debug("[Locolourtor] WS error: {}", error.getMessage());
        boolean shouldReconnect;
        synchronized (this) {
            if (this.webSocket != webSocket) {
                return;
            }
            this.webSocket = null;
            stopHeartbeat();
            shouldReconnect = isWorldActive.get();
        }
        if (shouldReconnect) {
            scheduleReconnect();
        }
    }

    private synchronized void startHeartbeat(WebSocket ws) {
        stopHeartbeat();
        pingTask = scheduler.scheduleAtFixedRate(
                () -> sendPing(ws),
                PING_INTERVAL_SECONDS,
                PING_INTERVAL_SECONDS,
                TimeUnit.SECONDS);
    }

    private synchronized void stopHeartbeat() {
        if (pingTask != null) {
            pingTask.cancel(false);
            pingTask = null;
        }
        cancelPongTimeout();
    }

    private synchronized void cancelPongTimeout() {
        if (pongTimeoutTask != null) {
            pongTimeoutTask.cancel(false);
            pongTimeoutTask = null;
        }
    }

    private synchronized void cancelReconnectTask() {
        if (reconnectTask != null) {
            reconnectTask.cancel(false);
            reconnectTask = null;
        }
    }

    private void sendPing(WebSocket ws) {
        synchronized (this) {
            if (this.webSocket != ws || !isWorldActive.get()) {
                return;
            }
            if (pongTimeoutTask != null && !pongTimeoutTask.isDone()) {
                return;
            }
            pongTimeoutTask = scheduler.schedule(
                    () -> handlePongTimeout(ws),
                    PONG_TIMEOUT_SECONDS,
                    TimeUnit.SECONDS);
        }

        ws.sendPing(ByteBuffer.allocate(0)).whenComplete((ignored, error) -> {
            if (error != null) {
                LOGGER.debug("[Locolourtor] WS ping failed: {}", error.getMessage());
                handleDeadConnection(ws, "Ping send failed");
            }
        });
    }

    private void handlePongTimeout(WebSocket ws) {
        LOGGER.warn("[Locolourtor] WS pong was not received after waiting {}s; reconnecting.", PONG_TIMEOUT_SECONDS);
        handleDeadConnection(ws, "Pong timeout");
    }

    private void handleDeadConnection(WebSocket ws, String reason) {
        boolean shouldReconnect;
        synchronized (this) {
            if (this.webSocket != ws) {
                return;
            }
            this.webSocket = null;
            stopHeartbeat();
            shouldReconnect = isWorldActive.get();
        }

        LOGGER.debug("[Locolourtor] Closing stale WS connection: {}", reason);
        try {
            ws.abort();
        } catch (Exception ignored) {
        }

        if (shouldReconnect) {
            scheduleReconnect();
        }
    }

    private void handleIncomingMessage(String jsonStr) {
        try {
            JsonObject json = GSON.fromJson(jsonStr, JsonObject.class);
            if (json == null || !json.has("type"))
                return;

            String type = json.get("type").getAsString();
            if ("colour_update".equals(type) && json.has("uuid")) {
                UUID uuid = UUID.fromString(json.get("uuid").getAsString());
                if (json.has("colour") && !json.get("colour").isJsonNull()) {
                    String hex = json.get("colour").getAsString();
                    int argb = hexToArgb(hex);
                    ColourCache.INSTANCE.put(uuid, argb);
                    LOGGER.debug("[Locolourtor] Synced colour for {}: {}", uuid, hex);
                } else {
                    ColourCache.INSTANCE.remove(uuid);
                    LOGGER.debug("[Locolourtor] Synced reset for {}", uuid);
                }
            }
        } catch (Exception e) {
            LOGGER.debug("[Locolourtor] Error processing sync message: {}", e.getMessage());
        }
    }

    private static Long extractRateLimitRetryAfter(Throwable error) {
        Throwable current = error;
        while (current != null) {
            if (current instanceof WebSocketHandshakeException handshakeEx) {
                HttpResponse<?> response = handshakeEx.getResponse();
                if (response != null && response.statusCode() == 429) {
                    return ColourSyncClient.parseRetryAfterSeconds(response.headers(), 60L);
                }
                return null;
            }
            current = current.getCause();
        }
        return null;
    }

    private synchronized void scheduleReconnect() {
        scheduleReconnect(null);
    }

    private synchronized void scheduleReconnect(Long minDelaySeconds) {
        if (!isWorldActive.get() || webSocket != null || isConnecting)
            return;
        if (reconnectTask != null && !reconnectTask.isDone())
            return;

        reconnectAttempts++;
        long backoffSec = Math.min((long) Math.pow(2, Math.min(reconnectAttempts, 5)), 30L);
        long delaySec = minDelaySeconds != null ? Math.max(backoffSec, minDelaySeconds) : backoffSec;

        reconnectTask = scheduler.schedule(() -> {
            synchronized (this) {
                reconnectTask = null;
                if (isWorldActive.get() && webSocket == null && !isConnecting) {
                    connect();
                }
            }
        }, delaySec, TimeUnit.SECONDS);
    }

    private static int hexToArgb(String hex) {
        String stripped = hex.startsWith("#") ? hex.substring(1) : hex;
        int rgb = Integer.parseInt(stripped, 16);
        return 0xFF000000 | rgb;
    }
}
