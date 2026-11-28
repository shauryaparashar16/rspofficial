// SECURITY: escape any user/database text before putting it into HTML.
function esc(v){ return String(v==null?'':v).replace(/[&<>"'`]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;','`':'&#96;'}[c])); }
window.esc = esc;
