/**
 * O botão "Exportar PDF" fica no cabeçalho (Index) e a exportação na página de
 * Relatórios (carregada sob demanda). O cabeçalho avisa por este evento.
 *
 * Antes, o cabeçalho procurava um botão [data-action="export-pdf"] que não
 * existia em lugar nenhum: o botão não fazia nada.
 */
export const ANALYTICS_EXPORT_PDF_EVENT = 'planiflow:analytics-export-pdf';

export function requestAnalyticsPdfExport(): void {
  window.dispatchEvent(new Event(ANALYTICS_EXPORT_PDF_EVENT));
}
