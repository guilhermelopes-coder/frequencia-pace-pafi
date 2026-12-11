// Regras de negócio compartilhadas pela API: catraca e fechamento do dia.
"use strict";

const DIAS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

const normMat = s => String(s || "").replace(/\D/g, "").replace(/^0+/, "");
const normNome = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
  .toUpperCase().replace(/\s+/g, " ").trim();

function diaSemana(iso) { return new Date(iso + "T12:00:00").getDay(); }

function turmaLabel(t) {
  if (!t) return "";
  const d = (t.dias || []).slice().sort().map(x => DIAS[x]).join("/");
  return `${t.nome || ""}${d ? " · " + d : ""}${t.inicio ? " " + t.inicio + (t.fim ? "–" + t.fim : "") : ""}`;
}

function registroBase(aluno, turmas, data) {
  const t = aluno.turmaId ? turmas[aluno.turmaId] : null;
  return {
    data, alunoId: aluno.id, nome: aluno.nome || "", projeto: aluno.projeto || "", unidade: aluno.unidade || "",
    turma: t ? turmaLabel(t) : (aluno.turma || ""), turmaId: aluno.turmaId || "", justificativa: "",
    atualizadoEm: new Date().toISOString()
  };
}

/**
 * Casa as entradas da catraca com os alunos ativos e devolve as presenças a gravar.
 * Regra: matrícula normalizada; sem matrícula, nome exato normalizado.
 * Só grava onde não há marcação no dia ou onde há falta automática.
 */
function presencasCatraca({ data, acessos, alunos, turmas, existentes }) {
  const porMat = new Map(), porNome = new Map();
  for (const l of acessos) {
    const m = normMat(l.matricula); if (m && !porMat.has(m)) porMat.set(m, l);
    const n = normNome(l.nome); if (n && !porNome.has(n)) porNome.set(n, l);
  }
  const gravar = []; const casados = new Set(); let jaTinham = 0;
  for (const a of alunos) {
    if (a.ativo === false) continue;
    const m = normMat(a.matricula);
    const l = m ? porMat.get(m) : porNome.get(normNome(a.nome));
    if (!l) continue;
    casados.add(normMat(l.matricula) || normNome(l.nome));
    const atual = existentes[a.id];
    if (atual && atual.origem !== "automatica") { jaTinham++; continue; }
    gravar.push({ id: `${data}_${a.id}`, data: { ...registroBase(a, turmas, data), status: "P", origem: "catraca", portaria: l.portaria || "" } });
  }
  // quem entrou com plano PACE/PAFI e não está cadastrado
  const vistos = new Set();
  const naoCadastrados = acessos.filter(l => /PACE|PAFI/i.test(`${l.plano || ""} ${l.modalidade || ""}`)).filter(l => {
    const k = normMat(l.matricula) || normNome(l.nome);
    if (casados.has(k) || vistos.has(k)) return false; vistos.add(k);
    return !alunos.some(a => (normMat(a.matricula) && normMat(a.matricula) === normMat(l.matricula)) || normNome(a.nome) === normNome(l.nome));
  }).map(l => ({ nome: l.nome || "", matricula: l.matricula || "", plano: l.plano || "", portaria: l.portaria || "" }));
  return { gravar, jaTinham, naoCadastrados };
}

/**
 * Faltas automáticas do dia: aluno ativo sem nenhuma marcação no dia.
 * Com turma: só nos dias da semana da turma. Sem turma: segunda a sábado,
 * a menos que config/regras.faltaSemTurma seja exatamente false. Domingo nunca.
 * unidadesComFalha: unidades cuja catraca não pôde ser lida — não recebem falta.
 */
function faltasDoDia({ data, alunos, turmas, existentes, regras, unidadesComFalha = [] }) {
  const dia = diaSemana(data);
  const gravar = []; let semTurmaPulados = 0, comTurma = 0, semTurma = 0;
  if (dia === 0) return { gravar, semTurmaPulados, comTurma, semTurma };
  for (const a of alunos) {
    if (a.ativo === false) continue;
    if (existentes[a.id]) continue;
    if (unidadesComFalha.includes(a.unidade)) continue;
    const t = a.turmaId ? turmas[a.turmaId] : null;
    if (t) {
      if (!(t.dias || []).includes(dia)) continue;
      comTurma++;
    } else {
      if (regras && regras.faltaSemTurma === false) { semTurmaPulados++; continue; }
      semTurma++;
    }
    gravar.push({ id: `${data}_${a.id}`, data: { ...registroBase(a, turmas, data), status: "F", origem: "automatica" } });
  }
  return { gravar, semTurmaPulados, comTurma, semTurma };
}

module.exports = { normMat, normNome, diaSemana, turmaLabel, presencasCatraca, faltasDoDia };
