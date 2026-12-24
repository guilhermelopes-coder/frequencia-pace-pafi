// Totais para o painel do celular. Nunca devolve nomes de alunos.
"use strict";

async function dadosPainel(pool, hoje) {
  const inicio = hoje.slice(0, 8) + "01";
  const [ativos, dias, turmas, log] = await Promise.all([
    pool.query(`SELECT data->>'projeto' AS projeto, data->>'unidade' AS unidade, count(*)::int AS n
      FROM docs WHERE col='alunos' AND data->>'ativo' IS DISTINCT FROM 'false' GROUP BY 1,2`),
    pool.query(`SELECT data->>'data' AS dia, data->>'projeto' AS projeto, data->>'unidade' AS unidade,
        data->>'status' AS status, count(*)::int AS n
      FROM docs WHERE col='frequencia' AND data->>'data' BETWEEN $1 AND $2 GROUP BY 1,2,3,4`, [inicio, hoje]),
    pool.query(`SELECT COALESCE(t.data->>'nome', 'Sem turma') AS turma, f.data->>'projeto' AS projeto,
        f.data->>'unidade' AS unidade, f.data->>'status' AS status, count(*)::int AS n
      FROM docs f LEFT JOIN docs t ON t.col='turmas' AND t.id = f.data->>'turmaId'
      WHERE f.col='frequencia' AND f.data->>'data' >= $1 AND f.data->>'data' < $2 GROUP BY 1,2,3,4`, [inicio, hoje]),
    pool.query("SELECT max(em) AS em FROM log_automacao WHERE tipo='catraca'")
  ]);
  return { data: hoje, ativos: ativos.rows, dias: dias.rows, turmas: turmas.rows, ultimaCatraca: log.rows[0].em };
}

module.exports = { dadosPainel };
