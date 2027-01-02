/** Relatório PDF do Planejamento: conteúdo, quebra de página e totais. */
import { describe, it, expect } from 'vitest';
import { jsPDF } from 'jspdf';
import { fixedByCategory, fixedByDay, fixedReportFileName, topRows, renderFixedReport, type FixedReportModel } from '@/lib/fixed/fixedReport';
import type { FixedItem } from '@/lib/fixed/fixedView';

const BRL = (v: string) => new RegExp(`^R\\$\\s*${v.replace(/\./g, '\\.')}$`);

function draw(model: FixedReportModel) {
  const pdf = new jsPDF('p', 'mm', 'a4');
  const texts: { text: string; x: number; y: number; page: number; right: number }[] = [];
  const original = pdf.text.bind(pdf);
  pdf.text = ((t: string | string[], x: number, y: number, opts?: { align?: string }) => {
    (Array.isArray(t) ? t : [t]).forEach((l, i) => texts.push({
      text: l, x, y: y + i * 3.3, page: pdf.getCurrentPageInfo().pageNumber,
      right: opts?.align === 'right' ? x : x + pdf.getTextWidth(l),
    }));
    return original(t, x, y, opts as never);
  }) as typeof pdf.text;
  renderFixedReport(pdf, model);
  return { pdf, texts, all: texts.map((t) => t.text) };
}

const item = (o: Partial<FixedItem>): FixedItem => ({
  id: 'x', description: 'Aluguel', amount: -1000, date: '2026-12-10', type: 'expense', category_id: 'c1', account_id: 'a1', ...o,
});
const base: FixedReportModel = {
  items: [
    item({ id: '1' }),
    item({ id: '2', description: 'Mercado', amount: -500, date: '2026-02-28', category_id: 'c2', is_provision: true }),
    item({ id: '3', description: 'Salário', amount: 5000, type: 'income', date: new Date(2026, 0, 5), category_id: 'c3' }),
  ],
  categories: [
    { id: 'c1', name: 'Moradia', color: '#ff0000' }, { id: 'c2', name: 'Alimentação', color: '#00ff00' }, { id: 'c3', name: 'Renda', color: '#0000ff' },
  ],
  accounts: [{ id: 'a1', name: 'Inter' }],
  filters: [],
  generatedAt: new Date(2027, 0, 1, 20, 0),
};

describe('relatório do Planejamento', () => {
  it('mostra os totais da tela, as duas tabelas, o dia e o selo de previsto', () => {
    const { all } = draw(base);
    for (const t of ['Relatório de Planejamento', 'Receitas fixas', 'Despesas fixas', 'Despesas por categoria', 'Maiores despesas', 'Despesas por conta', 'Moradia', 'Inter', '10', '28', '5', 'Previsto']) {
      expect(all).toContain(t);
    }
    for (const v of ['5.000,00', '1.500,00', '3.500,00']) {expect(all.some((t) => BRL(v).test(t))).toBe(true);}
    expect(all.filter((t) => t === 'Previsto')).toHaveLength(1);
  });

  it('só despesas: não cria a tabela de receitas; filtros aparecem na capa', () => {
    const { all } = draw({ ...base, items: [base.items[0]], filters: ['Despesa', 'Busca: "alu"'] });
    expect(all).not.toContain('Receitas fixas');
    expect(all).toContain('Filtros aplicados: Despesa  ·  Busca: "alu"');
  });

  it('lista longa quebra de página sem invadir o rodapé e repete o cabeçalho', () => {
    const items = Array.from({ length: 90 }, (_, i) => item({ id: String(i), description: `Conta ${i + 1}` }));
    const { pdf, texts, all } = draw({ ...base, items });
    expect(pdf.getNumberOfPages()).toBeGreaterThan(2);
    expect(all).toContain('Conta 90');
    expect(all).toContain('Despesas fixas (continuação)');
    const content = texts.filter((t) => !/^(Página|Gerado pelo)/.test(t.text));
    expect(Math.max(...content.map((t) => t.y))).toBeLessThanOrEqual(277);
  });

  it('textos compridos e valores altos não invadem a coluna vizinha', () => {
    const long = 'Assinatura anual do sistema de gestão financeira e contábil da empresa';
    const { texts } = draw({
      ...base,
      items: [item({ description: long, amount: -1234567.89, is_provision: true })],
      categories: [{ id: 'c1', name: long, color: '#123456' }],
      accounts: [{ id: 'a1', name: long }],
    });
    const tag = texts.find((x) => x.text === 'Previsto');
    const row = texts.filter((t) => t.y === tag?.y && t.page === tag?.page).sort((a, b) => a.x - b.x);
    expect(row).toHaveLength(6); // dia, nome, selo, categoria, conta, valor
    const pdf = new jsPDF('p', 'mm', 'a4');
    pdf.setFontSize(8.5);
    const valueLeft = row[5].x - pdf.getTextWidth(row[5].text);
    for (let i = 0; i < 4; i++) {expect(row[i].right).toBeLessThan(row[i + 1].x);}
    expect(row[4].right).toBeLessThan(valueLeft);
  });

  it('por categoria: soma, ordena e deixa "sem categoria" para a diferença', () => {
    const items = [item({ amount: -10 }), item({ amount: -5, category_id: 'c2' }), item({ amount: -7, category_id: 'c2' }), item({ amount: -3, category_id: null })];
    expect(fixedByCategory(items, base.categories).map((s) => [s.category, s.amount])).toEqual([['Alimentação', 12], ['Moradia', 10]]);
    expect(draw({ ...base, items }).all).toContain('Sem categoria');
  });

  it('dia a dia: soma por dia e acumula a partir de zero', () => {
    const days = fixedByDay(base.items);
    expect(days).toHaveLength(31);
    expect(days[4]).toEqual({ day: 5, income: 5000, expense: 0, balance: 5000 });
    expect(days[9]).toEqual({ day: 10, income: 0, expense: 1000, balance: 4000 });
    expect(days[30].balance).toBe(3500); // igual ao saldo mensal
  });

  it('comprometimento: sobra, falta e sem receitas', () => {
    expect(draw(base).all.some((t) => /usam 30% das receitas fixas\. Sobram R\$\s*3\.500,00/.test(t))).toBe(true);
    const short = draw({ ...base, items: [item({ amount: -3000, date: '2026-12-02' }), item({ amount: 1000, type: 'income', date: '2026-12-20' })] });
    expect(short.all.some((t) => /passam das receitas fixas em R\$\s*2\.000,00/.test(t))).toBe(true);
    expect(short.all).toContain('Ponto mais baixo: dia 2');
    const noIncome = draw({ ...base, items: base.items.slice(0, 2) });
    expect(noIncome.all).not.toContain('Quanto das receitas já está comprometido');
  });

  it('receita prevista: avisa quanto sobra ou falta sem ela', () => {
    const withForecast = (certain: number, forecast: number) => draw({ ...base, items: [
      item({ amount: -1000 }), item({ amount: certain, type: 'income' }), item({ amount: forecast, type: 'income', is_provision: true }),
    ] }).all.find((t) => t.startsWith('As receitas incluem'));
    expect(withForecast(700, 500)).toBe('As receitas incluem R$ 500,00 previstos. Sem esse valor, faltariam R$ 300,00 por mês.');
    expect(withForecast(1200, 500)).toBe('As receitas incluem R$ 500,00 previstos. Sem esse valor, sobrariam R$ 200,00 por mês.');
    expect(withForecast(1000, 500)).toBe('As receitas incluem R$ 500,00 previstos. Sem esse valor, não sobraria nada por mês.');
    expect(draw(base).all.some((t) => t.startsWith('As receitas incluem'))).toBe(false); // só a despesa é prevista
  });

  it('valores sem espaço fixo, que o jsPDF mede errado e desalinha', () => {
    expect(draw(base).all.filter((t) => t.includes('\u00a0'))).toEqual([]);
  });

  it('gráfico do mês: numera todos os dias, escreve os valores e o ponto mais baixo, sem sobrepor', () => {
    const { texts, all } = draw({ ...base, items: [
      item({ amount: -1000, date: '2026-12-26' }), item({ amount: -1118, date: '2026-12-27' }), item({ amount: 4311, type: 'income', date: '2026-12-28' }),
    ] });
    for (const v of ['1.000', '1.118', '4.311']) {expect(all).toContain(v);}
    expect(all).toContain('Dia 27: -R$ 2.118,00');
    expect(all).toContain('Fim do mês: R$ 2.193,00');
    expect(all.filter((t) => t === '17')).toHaveLength(2); // um eixo em cada quadro
    const [a, b] = ['1.000', '1.118'].map((v) => texts.find((t) => t.text === v));
    expect(Math.abs((a?.y ?? 0) - (b?.y ?? 0))).toBeGreaterThanOrEqual(2.5);
  });

  it('despesas acima das receitas, com filtro e aviso: gráfico e destaques cabem na capa', () => {
    const items = [
      ...Array.from({ length: 8 }, (_, i) => item({ amount: -1000, date: `2026-12-1${i}` })),
      item({ amount: 3000, type: 'income', is_provision: true, date: '2026-12-28' }),
    ];
    const { texts } = draw({ ...base, items, filters: ['Conta: Inter'] });
    expect(texts.find((t) => t.text === 'As 5 maiores despesas')?.page).toBe(1);
    expect(texts.find((t) => t.text === 'O traço marca onde as receitas acabam.')?.page).toBe(1);
  });

  it('maiores: o resto vira "Demais" e a soma fecha', () => {
    const rows = topRows(Array.from({ length: 15 }, (_, i) => ({ label: `L${i}`, amount: i + 1 })));
    expect(rows).toHaveLength(10);
    expect(rows[9]).toMatchObject({ label: 'Demais (6)', amount: 21 });
    expect(rows.reduce((s, r) => s + r.amount, 0)).toBe(120);
  });

  it('nenhum valor inválido nos desenhos, mesmo com um só lançamento ou valor zero', () => {
    for (const items of [[base.items[0]], [base.items[2]], [item({ amount: 0 }), item({ amount: 0, type: 'income' })]]) {
      const { pdf } = draw({ ...base, items });
      expect(pdf.output()).not.toMatch(/NaN|Infinity/);
    }
  });

  it('nome do arquivo com a data local', () => {
    expect(fixedReportFileName(new Date(2027, 0, 1, 23, 30))).toBe('Planejamento_PlaniFlow_2027-01-01.pdf');
  });
});
