// Frequência PACE & PAFI – ACM Rio
// Servidor: Express + PostgreSQL + login Google (@acmrio.org.br) + API da automação da catraca.
"use strict";

const path = require("path");
const crypto = require("crypto");
const express = require("express");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");
const { OAuth2Client } = require("google-auth-library");
const { presencasCatraca, faltasDoDia } = require("./lib/regras");
const { dadosPainel } = require("./lib/painel");

const PORT = process.env.PORT || 3000;
const DATABASE_URL = process.env.DATABASE_URL;
const SESSION_SECRET = process.env.SESSION_SECRET || "";
const AUTOMACAO_TOKEN = process.env.AUTOMACAO_TOKEN || "";
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const ALLOWED_DOMAIN = (process.env.ALLOWED_DOMAIN || "acmrio.org.br").toLowerCase();
const lista = v => String(v || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
const ADMIN_EMAILS = lista(process.env.ADMIN_EMAILS || "guilherme.lopes@acmrio.org.br");
const SUPERVISOR_EMAILS = lista(process.env.SUPERVISOR_EMAILS || "fabio.freitas@acmrio.org.br");

if (!DATABASE_URL) { console.error("Falta a variável DATABASE_URL."); process.exit(1); }
if (SESSION_SECRET.length < 32) { console.error("SESSION_SECRET precisa ter pelo menos 32 caracteres."); process.exit(1); }

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: /sslmode=require|proxy\.rlwy\.net/.test(DATABASE_URL) ? { rejectUnauthorized: false } : undefined
});
const google = new OAuth2Client(GOOGLE_CLIENT_ID || undefined);

const COLECOES = ["alunos", "frequencia", "turmas", "acesso", "config"];
const ID_RE = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
const DATA_RE = /^\d{4}-\d{2}-\d{2}$/;

async function migrar() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS docs (
      col text NOT NULL,
      id text NOT NULL,
      data jsonb NOT NULL,
      atualizado_em timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (col, id)
    );
    CREATE INDEX IF NOT EXISTS docs_freq_data ON docs ((data->>'data')) WHERE col = 'frequencia';
    CREATE TABLE IF NOT EXISTS arquivos (
      id text PRIMARY KEY,
      content_type text NOT NULL,
      nome text,
      dados bytea NOT NULL,
      criado_em timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS log_automacao (
      id bigserial PRIMARY KEY,
      em timestamptz NOT NULL DEFAULT now(),
      tipo text NOT NULL,
      resumo jsonb
    );
  `);
}

/* ---------------- acesso ---------------- */
const normEmail = s => String(s || "").trim().toLowerCase();
const idAcesso = e => normEmail(e).replace(/[^a-z0-9_.~:@+-]/g, "_");

async function papelDe(email) {
  const e = normEmail(email);
  if (!e) return null;
  if (ADMIN_EMAILS.includes(e)) return "admin";
  if (SUPERVISOR_EMAILS.includes(e)) return "supervisor";
  const r = await pool.query("SELECT data FROM docs WHERE col='acesso' AND id=$1", [idAcesso(e)]);
  const d = r.rows[0] && r.rows[0].data;
  return d && d.status === "ativo" && ["admin", "supervisor", "equipe"].includes(d.papel) ? d.papel : null;
}

async function autenticar(req, res, next) {
  try {
    const auth = req.get("authorization") || "";
    if (AUTOMACAO_TOKEN && auth.startsWith("Bearer ")) {
      const tok = auth.slice(7);
      const a = Buffer.from(tok), b = Buffer.from(AUTOMACAO_TOKEN);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        req.user = { email: "automacao", nome: "Automação", papel: "admin", automacao: true };
        return next();
      }
      return res.status(401).json({ erro: "Token da automação inválido." });
    }
    const c = req.cookies && req.cookies.sessao;
    if (!c) return res.status(401).json({ erro: "Faça login." });
    const s = jwt.verify(c, SESSION_SECRET);
    req.user = { email: s.email, nome: s.nome, foto: s.foto, papel: await papelDe(s.email) };
    next();
  } catch (e) {
    res.status(401).json({ erro: "Sessão expirada. Faça login de novo." });
  }
}
const ehGestor = u => u && (u.papel === "admin" || u.papel === "supervisor");
function exigePapel(req, res, next) { if (!req.user.papel) return res.status(403).json({ erro: "Sem acesso ao sistema." }); next(); }
function exigeGestor(req, res, next) { if (!ehGestor(req.user)) return res.status(403).json({ erro: "Somente administradores e supervisores." }); next(); }

/* ---------------- app ---------------- */
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(cookieParser());
app.use((req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});

app.get("/healthz", async (req, res) => {
  try { await pool.query("SELECT 1"); res.json({ ok: true }); } catch (e) { res.status(500).json({ ok: false }); }
});

app.get("/api/config", (req, res) => res.json({ googleClientId: GOOGLE_CLIENT_ID, dominio: ALLOWED_DOMAIN }));

app.post("/api/login", express.json({ limit: "20kb" }), async (req, res) => {
  try {
    if (!GOOGLE_CLIENT_ID) return res.status(503).json({ erro: "Login Google ainda não configurado (GOOGLE_CLIENT_ID)." });
    const ticket = await google.verifyIdToken({ idToken: String(req.body.credential || ""), audience: GOOGLE_CLIENT_ID });
    const p = ticket.getPayload() || {};
    const email = normEmail(p.email);
    if (!p.email_verified || !email.endsWith("@" + ALLOWED_DOMAIN) || (p.hd && p.hd.toLowerCase() !== ALLOWED_DOMAIN)) {
      return res.status(403).json({ erro: `Use a sua conta Google @${ALLOWED_DOMAIN}.` });
    }
    const token = jwt.sign({ email, nome: p.name || "", foto: p.picture || "" }, SESSION_SECRET, { expiresIn: "30d" });
    res.cookie("sessao", token, { httpOnly: true, secure: req.secure, sameSite: "lax", maxAge: 30 * 864e5 });
    res.json({ ok: true });
  } catch (e) {
    res.status(401).json({ erro: "Não foi possível validar o login Google." });
  }
});
app.post("/api/logout", (req, res) => { res.clearCookie("sessao"); res.json({ ok: true }); });

app.get("/api/me", autenticar, async (req, res) => {
  const u = req.user;
  let pedido = null;
  if (!u.papel && !u.automacao) {
    const r = await pool.query("SELECT data FROM docs WHERE col='acesso' AND id=$1", [idAcesso(u.email)]);
    pedido = r.rows[0] ? r.rows[0].data.status : null;
  }
  res.json({ email: u.email, nome: u.nome, foto: u.foto, papel: u.papel, pedido,
    fixos: Object.fromEntries([...ADMIN_EMAILS.map(e => [e, "admin"]), ...SUPERVISOR_EMAILS.map(e => [e, "supervisor"])]) });
});

// Pedido de acesso de quem ainda não tem papel
app.post("/api/pedir-acesso", autenticar, async (req, res) => {
  const u = req.user;
  if (u.papel) return res.json({ ok: true });
  const id = idAcesso(u.email);
  const r = await pool.query("SELECT data FROM docs WHERE col='acesso' AND id=$1", [id]);
  if (r.rows[0]) return res.json({ ok: true, status: r.rows[0].data.status });
  await upsert("acesso", id, { email: u.email, nome: u.nome || "", papel: "equipe", status: "pendente", em: new Date().toISOString() });
  res.json({ ok: true, status: "pendente" });
});

/* ---------------- documentos ---------------- */
async function upsert(col, id, data, client = pool) {
  await client.query(
    `INSERT INTO docs (col, id, data, atualizado_em) VALUES ($1,$2,$3,now())
     ON CONFLICT (col, id) DO UPDATE SET data = EXCLUDED.data, atualizado_em = now()`,
    [col, id, data]);
}
async function listar(col, filtros = {}) {
  const cond = ["col=$1"], args = [col];
  if (filtros.data) { args.push(filtros.data); cond.push(`data->>'data' = $${args.length}`); }
  if (filtros.de) { args.push(filtros.de); cond.push(`data->>'data' >= $${args.length}`); }
  if (filtros.ate) { args.push(filtros.ate); cond.push(`data->>'data' <= $${args.length}`); }
  const r = await pool.query(`SELECT id, data, atualizado_em FROM docs WHERE ${cond.join(" AND ")} ORDER BY id`, args);
  return r.rows.map(x => ({ ...x.data, id: x.id, _em: x.atualizado_em }));
}
function podeEscrever(u, col, id, data) {
  if (col === "frequencia") return !!u.papel;
  if (col === "acesso") {
    if (!ehGestor(u)) return false;
    if (u.papel === "supervisor" && data && data.papel && data.papel !== "equipe") return false;
    return true;
  }
  return ehGestor(u); // alunos, turmas, config
}
function validarColId(req, res) {
  const { col, id } = req.params;
  if (!COLECOES.includes(col)) { res.status(404).json({ erro: "Coleção desconhecida." }); return false; }
  if (id !== undefined && !ID_RE.test(id)) { res.status(400).json({ erro: "Identificador inválido." }); return false; }
  return true;
}

app.get("/api/docs/:col", autenticar, exigePapel, async (req, res) => {
  if (!validarColId(req, res)) return;
  const f = {};
  for (const k of ["data", "de", "ate"]) if (req.query[k]) { if (!DATA_RE.test(req.query[k])) return res.status(400).json({ erro: "Data inválida." }); f[k] = req.query[k]; }
  res.json(await listar(req.params.col, f));
});

app.put("/api/docs/:col/:id", autenticar, exigePapel, express.json({ limit: "512kb" }), async (req, res) => {
  if (!validarColId(req, res)) return;
  const { col, id } = req.params; const data = req.body;
  if (!data || typeof data !== "object" || Array.isArray(data)) return res.status(400).json({ erro: "Documento inválido." });
  delete data.id; delete data._em;
  if (!podeEscrever(req.user, col, id, data)) return res.status(403).json({ erro: "Sem permissão para alterar isso." });
  if (col === "acesso" && req.user.papel === "supervisor") {
    const r = await pool.query("SELECT data FROM docs WHERE col='acesso' AND id=$1", [id]);
    if (r.rows[0] && r.rows[0].data.papel !== "equipe" && r.rows[0].data.status === "ativo") return res.status(403).json({ erro: "Somente o administrador altera supervisores e administradores." });
  }
  await upsert(col, id, data);
  res.json({ ok: true });
});

app.delete("/api/docs/:col/:id", autenticar, exigePapel, async (req, res) => {
  if (!validarColId(req, res)) return;
  const { col, id } = req.params;
  if (!podeEscrever(req.user, col, id, null)) return res.status(403).json({ erro: "Sem permissão." });
  if (col === "acesso" && req.user.papel === "supervisor") {
    const r = await pool.query("SELECT data FROM docs WHERE col='acesso' AND id=$1", [id]);
    if (r.rows[0] && r.rows[0].data.papel !== "equipe" && r.rows[0].data.status === "ativo") return res.status(403).json({ erro: "Somente o administrador remove supervisores e administradores." });
  }
  await pool.query("DELETE FROM docs WHERE col=$1 AND id=$2", [col, id]);
  res.json({ ok: true });
});

// Gravação em lote (automação e importações)
app.post("/api/docs/:col/lote", autenticar, exigePapel, express.json({ limit: "10mb" }), async (req, res) => {
  if (!validarColId(req, res)) return;
  const col = req.params.col; const ops = Array.isArray(req.body.ops) ? req.body.ops : null;
  if (!ops || ops.length > 2000) return res.status(400).json({ erro: "Envie de 1 a 2000 operações em ops." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const o of ops) {
      if (!ID_RE.test(String(o.id || ""))) throw new Error("id inválido: " + o.id);
      if (!podeEscrever(req.user, col, o.id, o.data)) throw new Error("sem permissão");
      if (o.op === "delete") await client.query("DELETE FROM docs WHERE col=$1 AND id=$2", [col, o.id]);
      else { const d = { ...(o.data || {}) }; delete d.id; delete d._em; await upsert(col, o.id, d, client); }
    }
    await client.query("COMMIT");
    res.json({ ok: true, n: ops.length });
  } catch (e) {
    await client.query("ROLLBACK");
    res.status(400).json({ erro: e.message });
  } finally { client.release(); }
});

/* ---------------- arquivos (fotos, PAR-Q+, atestados) ---------------- */
const TIPOS = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"]);
app.post("/api/arquivos", autenticar, exigePapel, express.raw({ type: () => true, limit: "20mb" }), async (req, res) => {
  const tipo = String(req.get("content-type") || "").split(";")[0].trim();
  if (!TIPOS.has(tipo)) return res.status(415).json({ erro: "Envie JPG, PNG ou PDF." });
  if (!req.body || !req.body.length) return res.status(400).json({ erro: "Arquivo vazio." });
  const id = crypto.randomBytes(16).toString("hex");
  const nome = decodeURIComponent(String(req.get("x-nome-arquivo") || "")).slice(0, 200);
  await pool.query("INSERT INTO arquivos (id, content_type, nome, dados) VALUES ($1,$2,$3,$4)", [id, tipo, nome, req.body]);
  res.json({ id, url: "/api/arquivos/" + id });
});
app.get("/api/arquivos/:id", autenticar, exigePapel, async (req, res) => {
  if (!/^[a-f0-9]{16,64}$/i.test(req.params.id)) return res.status(404).end();
  const r = await pool.query("SELECT content_type, nome, dados FROM arquivos WHERE id=$1", [req.params.id]);
  if (!r.rows[0]) return res.status(404).end();
  res.set("Content-Type", r.rows[0].content_type);
  res.set("Cache-Control", "private, max-age=86400");
  res.set("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(r.rows[0].nome || "arquivo")}`);
  res.send(r.rows[0].dados);
});

/* ---------------- catraca e fechamento do dia ---------------- */
async function carregarBase(data) {
  const [alunos, turmasL, cfg, freq] = await Promise.all([
    listar("alunos"), listar("turmas"), listar("config"), listar("frequencia", { data })]);
  const turmas = Object.fromEntries(turmasL.map(t => [t.id, t]));
  const regras = (cfg.find(c => c.id === "regras")) || {};
  const existentes = Object.fromEntries(freq.filter(f => f.alunoId).map(f => [f.alunoId, f]));
  return { alunos, turmas, regras, existentes };
}
async function gravarLote(itens) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const it of itens) await upsert("frequencia", it.id, it.data, client);
    await client.query("COMMIT");
  } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
}

// A rotina do Claude envia aqui as entradas lidas do Pacto (Totalizador de Acessos).
app.post("/api/catraca", autenticar, exigeGestor, express.json({ limit: "10mb" }), async (req, res) => {
  const { data, acessos } = req.body || {};
  if (!DATA_RE.test(String(data || "")) || !Array.isArray(acessos)) return res.status(400).json({ erro: "Envie data (AAAA-MM-DD) e acessos (lista)." });
  const base = await carregarBase(data);
  const r = presencasCatraca({ data, acessos, ...base });
  await gravarLote(r.gravar);
  const resumo = { data, lidas: acessos.length, presencasNovas: r.gravar.length, jaMarcados: r.jaTinham, naoCadastrados: r.naoCadastrados };
  await pool.query("INSERT INTO log_automacao (tipo, resumo) VALUES ('catraca',$1)", [resumo]);
  res.json(resumo);
});

// Lança falta para quem não tem marcação no dia (rotina das 22h ou botão "Fechar dia").
app.post("/api/fechar-dia", autenticar, exigeGestor, express.json({ limit: "20kb" }), async (req, res) => {
  const { data } = req.body || {};
  const unidadesComFalha = Array.isArray(req.body.unidadesComFalha) ? req.body.unidadesComFalha : [];
  if (!DATA_RE.test(String(data || ""))) return res.status(400).json({ erro: "Envie data (AAAA-MM-DD)." });
  const base = await carregarBase(data);
  const r = faltasDoDia({ data, ...base, unidadesComFalha });
  await gravarLote(r.gravar);
  const resumo = { data, faltasLancadas: r.gravar.length, comTurma: r.comTurma, semTurma: r.semTurma, semTurmaPulados: r.semTurmaPulados, unidadesComFalha };
  await pool.query("INSERT INTO log_automacao (tipo, resumo) VALUES ('fechar-dia',$1)", [resumo]);
  res.json(resumo);
});

app.get("/api/automacao/log", autenticar, exigeGestor, async (req, res) => {
  const r = await pool.query("SELECT em, tipo, resumo FROM log_automacao ORDER BY id DESC LIMIT 30");
  res.json(r.rows);
});

/* ---------------- painel do celular (só totais, sem nomes) ---------------- */
app.get("/api/painel", autenticar, exigePapel, async (req, res) => {
  const hoje = String(req.query.data || "");
  if (!DATA_RE.test(hoje)) return res.status(400).json({ erro: "Envie data (AAAA-MM-DD)." });
  try {
    res.set("Cache-Control", "no-store");
    res.json(await dadosPainel(pool, hoje));
  } catch (e) { console.error("painel:", e.message); res.status(500).json({ erro: "Não foi possível montar o painel." }); }
});

/* ---------------- importação do backup do app antigo ---------------- */
app.post("/api/importar", autenticar, express.json({ limit: "200mb" }), async (req, res) => {
  if (req.user.papel !== "admin") return res.status(403).json({ erro: "Somente o administrador importa backups." });
  const b = req.body || {};
  if (!b.colecoes || typeof b.colecoes !== "object") return res.status(400).json({ erro: "Arquivo de backup inválido." });
  const client = await pool.connect(); const cont = {};
  try {
    await client.query("BEGIN");
    for (const col of COLECOES) {
      const itens = Array.isArray(b.colecoes[col]) ? b.colecoes[col] : [];
      cont[col] = 0;
      for (const it of itens) {
        if (!it || !ID_RE.test(String(it.id || "")) || typeof it.data !== "object") continue;
        await upsert(col, it.id, it.data, client); cont[col]++;
      }
    }
    let arqs = 0;
    for (const a of Array.isArray(b.arquivos) ? b.arquivos : []) {
      if (!a || !/^[A-Za-z0-9_-]{8,64}$/.test(String(a.id || "")) || !a.base64) continue;
      const tipo = TIPOS.has(a.contentType) ? a.contentType : "application/octet-stream";
      await client.query(`INSERT INTO arquivos (id, content_type, nome, dados) VALUES ($1,$2,$3,$4)
        ON CONFLICT (id) DO UPDATE SET content_type=EXCLUDED.content_type, dados=EXCLUDED.dados`,
        [String(a.id), tipo, a.nome || "", Buffer.from(a.base64, "base64")]);
      arqs++;
    }
    await client.query("COMMIT");
    res.json({ ok: true, ...cont, arquivos: arqs });
  } catch (e) { await client.query("ROLLBACK"); res.status(500).json({ erro: "Falha ao importar: " + e.message }); }
  finally { client.release(); }
});

/* ---------------- front-end ---------------- */
app.use(express.static(path.join(__dirname, "public"), { index: "index.html", maxAge: "1h",
  setHeaders: (res, p) => { if (p.endsWith(".html") || p.endsWith("sw.js")) res.set("Cache-Control", "no-cache"); } }));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

migrar().then(() => app.listen(PORT, () => console.log(`Frequência PACE & PAFI rodando na porta ${PORT}`)))
  .catch(e => { console.error("Erro ao preparar o banco:", e); process.exit(1); });
