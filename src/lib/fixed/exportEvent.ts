/**
 * O botão "Exportar PDF" do Planejamento fica no cabeçalho (Index) e os filtros
 * ficam na página. O cabeçalho avisa por este evento, como nas Análises.
 */
export const FIXED_EXPORT_PDF_EVENT = 'planiflow:fixed-export-pdf';

export function requestFixedPdfExport(): void {
  window.dispatchEvent(new Event(FIXED_EXPORT_PDF_EVENT));
}
