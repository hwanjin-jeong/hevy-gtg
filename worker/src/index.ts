import { Hono } from "hono";
import type { AppEnv } from "./lib/session";
import { api } from "./routes/api";
import { oauth } from "./routes/oauth";

const app = new Hono<AppEnv>();

app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  if (c.res.headers.get("Content-Type")?.toLowerCase().includes("text/html")) {
    c.header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'");
  }
  if (/^\/(?:api|oauth)(?:\/|$)/.test(c.req.path)) c.header("Cache-Control", "no-store");
});

app.route("/oauth", oauth);
app.route("/api", api);
app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));
app.all("/oauth/*", (c) => c.json({ error: "not_found" }, 404));
app.get("*", (c) => c.env.ASSETS.fetch(c.req.raw));
app.onError((_error, c) => c.json({ error: "internal_error" }, 500));

export default app;
