/* global document */
// Tema antes da primeira pintura (padrão claro), para não piscar escuro em quem usa o claro.
try {
  var t = localStorage.getItem('finapp.theme') || 'light';
  if (t !== 'system') document.documentElement.setAttribute('data-theme', t);
} catch {
  document.documentElement.setAttribute('data-theme', 'light');
}
