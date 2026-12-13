# Frequência PACE & PAFI – ACM Rio

**Endereço:** https://frequencia-app-production.up.railway.app

Controle de frequência dos projetos sociais **PACE** e **PAFI** (unidades Lapa e Ilha): ficha do aluno com foto, PAR-Q+ e atestado, chamada com presença/falta/justificativa, turmas e horários, relatório mensal ou diário em PDF, perfis de acesso e importação automática da catraca do Pacto.

## Como funciona

- **Servidor**: Node.js 20 + Express (`server.js`), banco PostgreSQL.
- **Front-end**: `public/index.html` (página única), instalável como app (PWA) no Windows, Android e iPhone.
- **Login**: conta Google do domínio `@acmrio.org.br` (Google Identity Services).
- **Perfis**:
  - Administrador fixo: `ADMIN_EMAILS` (guilherme.lopes@acmrio.org.br)
  - Supervisor fixo: `SUPERVISOR_EMAILS` (fabio.freitas@acmrio.org.br)
  - Equipe Social: pede acesso no primeiro login; administrador ou supervisor autoriza na aba **Equipe**. Só o administrador cria outros supervisores/administradores.
- **Arquivos** (fotos, PAR-Q+, atestados): gravados no próprio PostgreSQL (tabela `arquivos`).

## Automação da catraca

A leitura do Pacto é feita pela rotina agendada do Claude (conector *Pacto Soluções*), que envia os dados para esta API com a chave `AUTOMACAO_TOKEN`:

| Rotina | Horário (America/Sao_Paulo) | Chamadas |
|---|---|---|
| Catraca durante o dia | de hora em hora, seg–sáb, 7h–21h | `POST /api/catraca` |
| Fechar o dia | 22h13, seg–sáb | `POST /api/catraca` + `POST /api/fechar-dia` (hoje e ontem) |

Regras (em `lib/regras.js`):

- **Presença (P)**: aluno ativo cuja matrícula (só dígitos, sem zeros à esquerda) — ou, sem matrícula, o nome exato — aparece nas entradas do dia. Só grava onde não há marcação ou onde há falta automática.
- **Falta (F) automática**: aluno ativo sem nenhuma marcação no dia. Com turma: só nos dias da turma. Sem turma: segunda a sábado (desligável em *Turmas → Lançar falta automática também para alunos sem turma*). Domingo nunca. Unidade cuja catraca não pôde ser lida não recebe falta.
- Marcações do professor e justificativas (**J**) nunca são alteradas.

### API da automação

Cabeçalho: `Authorization: Bearer <AUTOMACAO_TOKEN>`.

```
POST /api/catraca     {"data":"AAAA-MM-DD","acessos":[{"matricula":"...","nome":"...","plano":"...","portaria":"Lapa"}]}
POST /api/fechar-dia  {"data":"AAAA-MM-DD","unidadesComFalha":["Ilha"]}
GET  /api/automacao/log
```

## Variáveis de ambiente

Veja `.env.example`. No Railway: `DATABASE_URL=${{Postgres.DATABASE_URL}}`, `SESSION_SECRET`, `AUTOMACAO_TOKEN`, `GOOGLE_CLIENT_ID`, `ALLOWED_DOMAIN`, `ADMIN_EMAILS`, `SUPERVISOR_EMAILS`, `TZ=America/Sao_Paulo`.

### Criar o GOOGLE_CLIENT_ID

1. <https://console.cloud.google.com/apis/credentials> (projeto da ACM) → **Criar credenciais → ID do cliente OAuth**.
2. Tipo **Aplicativo da Web**. Em **Origens JavaScript autorizadas**, coloque o endereço do app (ex.: `https://frequencia-app-production.up.railway.app`).
3. Na tela de consentimento, escolha **Interno** (só contas @acmrio.org.br).
4. Copie o *ID do cliente* para a variável `GOOGLE_CLIENT_ID` no Railway.

## Migração do app antigo (Claude)

No app antigo, aba **Equipe → Exportar backup**: baixa `backup-frequencia-AAAA-MM-DD.json` com alunos, turmas, frequência, acessos, configurações, fotos e anexos. No app novo, aba **Equipe → Importar backup do app antigo** (só administrador). Reimportar não duplica.

## Rodar localmente

```bash
npm install
cp .env.example .env   # preencha os valores
node --env-file=.env server.js
```
