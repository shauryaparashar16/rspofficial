import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getFirestore, collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc, query, where, orderBy, getCountFromServer, serverTimestamp, runTransaction, writeBatch } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyA5SxmBPSm-YKMgAWnM3HFzPZX5bTu-wJA",
  authDomain: "rspbharat.firebaseapp.com",
  projectId: "rspbharat",
  storageBucket: "rspbharat.firebasestorage.app",
  messagingSenderId: "719904176037",
  appId: "1:719904176037:web:8eef00f2bcc8a934111a4c"
};

const app  = initializeApp(firebaseConfig);
const db   = getFirestore(app);
const auth = getAuth(app);
// Secondary app instance: used only by admins to create accounts without signing themselves out
const PAGE = document.body.dataset.page || 'home';
const PAGE_URL = {home:'/', vision:'/about/', campaigns:'/campaigns/', news:'/news/', team:'/leadership/', contact:'/contact/', donate:'/donate/', dashboard:'/member/', writer:'/writer/', admin:'/admin/', privacy:'/privacy/', terms:'/terms/', refund:'/refund-policy/', disclaimer:'/disclaimer/'};
const secondaryApp  = initializeApp(firebaseConfig, 'secondary');
const secondaryAuth = getAuth(secondaryApp);

let allMembers = [], allPosts = [], currentUser = null, currentWriter = null;
let pollOptions = [], allPolls = [], currentPollId = null, selectedPollOption = null;

// ── RATE LIMITING ──
const _loginState = { attempts: 0, lastAttempt: 0 };

// ── HELPERS ──
function safeUrl(u){ u = String(u||'').trim(); return (/^(https?:|data:image\/)/i.test(u) || /^\/(?!\/)/.test(u)) ? u : ''; }
window.safeUrl = safeUrl;
function cap(s){ return s ? s.charAt(0).toUpperCase()+s.slice(1) : ''; }

function showToast(msg, type=''){
  const t = document.getElementById('toast');
  document.getElementById('toastMsg').textContent = msg;
  document.getElementById('toastIcon').textContent = type==='success'?'✓':type==='error'?'✕':'ℹ';
  t.className = 'toast show' + (type ? ' '+type : '');
  setTimeout(() => t.classList.remove('show'), 3500);
}
function openModal(id)  { const el = document.getElementById(id); el.classList.add('open'); el.scrollTop = 0; }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }
function toggle(id, show) {
  const e = document.getElementById(id);
  if (e) { show ? e.classList.remove('hidden') : e.classList.add('hidden'); }
}
window.openModal  = openModal;
window.closeModal = closeModal;
window.showToast  = showToast;

document.querySelectorAll('.modal-overlay').forEach(el => {
  el.addEventListener('click', e => { if (e.target === el) el.classList.remove('open'); });
});

// ── LOAD DATA ──
async function loadAllMembers() {
  // Admins read full member records; normal members only get public profiles
  // (no phone / email). The Firestore rules enforce this on the server.
  const isAdm = currentUser && currentUser.role === 'admin';
  try {
    const s = await getDocs(collection(db, isAdm ? 'members' : 'publicProfiles'));
    allMembers = s.docs.map(d => ({ ...d.data(), _docId: d.id }));
    window._membersError = null;
  } catch (e) {
    allMembers = []; window._membersError = e.code || e.message;
    if (isAdm) showAdminDiagnostic();
  }
  return allMembers;
}

// Find the member record for the signed-in Firebase user.
async function fetchMyMember(fireUser) {
  try {
    const r = await getDoc(doc(db, 'roles', fireUser.uid));
    if (r.exists()) {
      const m = await getDoc(doc(db, 'members', r.data().memberId));
      if (m.exists()) return { ...m.data(), role: r.data().role, _docId: m.id };
      window._roleProblem = 'member-missing:' + r.data().memberId;
    } else window._roleProblem = 'no-role-doc';
  } catch (e) { window._roleProblem = 'role-read-failed:' + (e.code || e.message); }
  // Fallback for accounts not yet migrated: own doc by uid (role treated as 'member'
  // by the server until the admin runs the migration).
  try {
    const q = await getDocs(query(collection(db,'members'), where('uid','==', fireUser.uid)));
    if (!q.empty) return { ...q.docs[0].data(), _docId: q.docs[0].id, _roleFallback: true };
  } catch (e) {}
  return null;
}

// Phone / RSP-ID  ->  login email (via the 'lookup' collection, single-key reads only)
async function lookupLogin(id) {
  if (id.includes('@')) return { email: id.toLowerCase() };   // email login always works
  const key = /^rsp-/i.test(id) ? id.toUpperCase() : id.replace(/\s+/g, '');
  try {
    const d = await getDoc(doc(db, 'lookup', key));
    return d.exists() ? d.data() : null;
  } catch (e) { return null; }
}

// News comes from two places: posts written in the writer panel (Firestore) and the
// organisation's Blogger site, which Netlify serves on our own domain at /blog-feed/.
const toDateObj = d => d instanceof Date ? d : (d && d.toDate ? d.toDate() : new Date(d || 0));
function bigImg(u) { return String(u || '').replace(/\/(s\d+(-[a-z]+)?|w\d+-h\d+(-[a-z-]+)?)\//, '/s1200/'); }
function blogEntryToPost(e) {
  const html = (e.content || e.summary || { $t: '' }).$t;
  const alt = (e.link || []).find(l => l.rel === 'alternate') || {};
  const path = (alt.href || '').replace(/^https?:\/\/[^/]+/, '');
  const tmp = document.createElement('template');
  tmp.innerHTML = window.DOMPurify ? DOMPurify.sanitize(html.replace(/<(br|\/p|\/div|\/h[1-6]|\/li)\b[^>]*>/gi, ' $&')) : '';
  const first = tmp.content.querySelector('img');
  const text = (tmp.content.textContent || '').replace(/Tags:.*$/s, '').replace(/\s+/g, ' ').trim();
  const body = html.replace(/(blogger\.googleusercontent\.com\/img\/[^"']+?)\/(s\d+(-[a-z]+)?|w\d+-h\d+(-[a-z-]+)?)\//g, '$1/s1200/');
  return {
    _id: 'b' + path.replace(/[^a-z0-9]+/gi, '-'), title: e.title.$t.replace(/🚩/g, '').trim(),
    body, excerpt: text.length > 170 ? text.slice(0, 170) + '…' : text,
    img: first ? bigImg(first.getAttribute('src')) : '',
    category: (e.category && e.category[0] && e.category[0].term) || 'समाचार',
    author: 'RSP Desk', createdAt: new Date(e.published.$t), source: 'blog', path
  };
}
async function loadBlogPosts() {
  try {
    const r = await fetch('/blog-feed/posts/default?alt=json&max-results=100');
    if (!r.ok) return [];
    const j = await r.json();
    return (j.feed.entry || []).map(blogEntryToPost);
  } catch (e) { return []; }
}
let _postsPromise = null;
async function loadPosts() {
  if (_postsPromise) return _postsPromise;
  _postsPromise = (async () => {
    const [live, blog] = await Promise.all([
      getDocs(query(collection(db, 'posts'), orderBy('createdAt', 'desc'))).then(s => s.docs.map(d => ({ ...d.data(), _id: d.id }))).catch(() => []),
      loadBlogPosts()
    ]);
    let list = [...live, ...blog, ...EXTRA_POSTS];
    if (!list.length) list = [...STATIC_POSTS];
    const seen = new Set();
    list = list.filter(p => { const k = (p.title || '').replace(/[^\u0900-\u097Fa-z0-9]/gi, '').slice(0, 22); if (seen.has(k)) return false; seen.add(k); return true; });
    list.sort((a, b) => toDateObj(b.createdAt) - toDateObj(a.createdAt));
    allPosts = list;
    return allPosts;
  })();
  return _postsPromise;
}

// ── STATIC POSTS (shown until Firebase posts exist) ──
const EXTRA_POSTS = [];
const STATIC_POSTS = [
  { _id:'sp1', title:'ABP एंकर प्रतिमा मिश्रा के खिलाफ RSP जिलाध्यक्ष ने दी तहरीर',
    excerpt:'ABP न्यूज की एंकर प्रतिमा मिश्रा उर्फ प्रतिमा यादव के खिलाफ विवाद खड़ा हो गया है।',
    body:`<p>ABP न्यूज की एंकर प्रतिमा मिश्रा उर्फ प्रतिमा यादव के खिलाफ विवाद खड़ा हो गया है। RSP राष्ट्रीय सवर्ण परिषद् के जिलाध्यक्ष ने स्थानीय थाने में तहरीर दी।</p><h3 style="font-family:Mukta,sans-serif;font-size:1.3rem;font-weight:800;color:#0A1628;margin:1.5rem 0 .75rem;">क्या है मामला?</h3><p>एंकर पर आरोप है कि उन्होंने जातीय भेदभाव को बढ़ावा देने वाली भाषा का उपयोग किया। RSP संगठन ने इसे लेकर कड़ा विरोध दर्ज कराया। संगठन का मानना है कि मीडिया को जातीय पूर्वाग्रह से मुक्त होना चाहिए।</p>`,
    category:'समाचार', author:'RSP Desk',
    img:'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEjO8A5OKBzIb10Z6G-T0ASJXUVBqrEa6WCCbJsrveJ1jPEOmI7hIBTQa9EM0zLO84HxLltmN2JHbKzPtd2Va0Q0z3KBJ4HjVjPwYqiVV39XsmbdF7dTAZkG9V3OFWIzeMNWdrZRp-S43vAJuBvKzgvk-halak24vaxkCmDM-tLI4ebGZ_AywjV-JwCkBgg/w400/1000086570.jpg',
    createdAt: new Date('2025-09-13') },
  { _id:'sp2', title:'ब्राह्मण उत्पीड़न के विरुद्ध खड़ी हुई राष्ट्रीय सवर्ण परिषद',
    excerpt:'इटावा जनपद के दादरपुर गांव में ब्राह्मण परिवार के साथ हुई अन्यायपूर्ण घटना के विरोध में RSP ने मोर्चा संभाला।',
    body:`<p>इटावा जनपद के दादरपुर गांव में एक ब्राह्मण परिवार के साथ अन्यायपूर्ण व्यवहार हुआ जिसके विरोध में राष्ट्रीय सवर्ण परिषद् ने मोर्चा संभाल लिया।</p><h3 style="font-family:Mukta,sans-serif;font-size:1.3rem;font-weight:800;color:#0A1628;margin:1.5rem 0 .75rem;">RSP का विरोध</h3><p>संगठन के कार्यकर्ताओं ने प्रशासन के सामने ज्ञापन सौंपा और त्वरित कार्यवाही की मांग की। RSP राष्ट्रीय अध्यक्ष पं॰ पंकज धवरैय्या ने व्यक्तिगत रूप से इस मामले की जानकारी ली।</p><p>उन्होंने स्पष्ट किया कि जब तक जातीय उत्पीड़न जारी रहेगा, RSP उसके खिलाफ आवाज उठाता रहेगा।</p>`,
    category:'न्याय', author:'RSP Desk',
    img:'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEhjkl28eOdFEj935-Ol01_Q-sUDbg3LWhVe3o3pmnu2DtCipASDqLaIZmKrCoURyz-TNSKszYwtk0GaBEzKh_AdUH6jmKrNvLM8D2OS-HBLVuCE1XEsH_aVJyB1W3GQ-HkCWMGU8lvlxeMXEKx4yCzlSGoGHsXPmCrM_LzCS-ra-ftXEB2fBJKvOQmN93I/w400/1001437948.jpg',
    createdAt: new Date('2025-07-04') },
  { _id:'sp3', title:'पं॰ पंकज धवरैय्या ब्राह्मण परिवार से मिलने इटावा गए',
    excerpt:'इटावा (दादरपुर) — बुधवार को ब्राह्मण परिवार से मिलने RSP राष्ट्रीय अध्यक्ष स्वयं पहुंचे।',
    body:`<p>RSP राष्ट्रीय अध्यक्ष पं॰ पंकज धवरैय्या इटावा के दादरपुर गांव में पीड़ित ब्राह्मण परिवार से मिलने स्वयं पहुंचे। इस दौरान उन्होंने परिवार की समस्याएं सुनीं और उन्हें न्याय दिलाने का आश्वासन दिया।</p><h3 style="font-family:Mukta,sans-serif;font-size:1.3rem;font-weight:800;color:#0A1628;margin:1.5rem 0 .75rem;">परिवार से मुलाकात</h3><p>पं॰ धवरैय्या ने कहा कि RSP हर पीड़ित के साथ खड़ा है। जब तक जातीय भेदभाव समाप्त नहीं होता, हमारा संघर्ष जारी रहेगा।</p>`,
    category:'संगठन', author:'RSP Desk',
    img:'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEhikY2UERvDrWWkcg20baKxQ4hrza1QuUZYAB0spZo3hWNxMnkSzCRjw0wAOeFpr1se_o-JDb_MGJYkB3BUCF95jIKBX_aq055pu_7AqFj8NFcZSWItzR_tUA0Al2c0ymi8mutuvQlC-7mew0ZbbLttkqlhj9ytbdzAysMq0cQWtrJKS7AArw_jqZ00s3A/w400/1001407926.jpg',
    createdAt: new Date('2025-06-29') },
  { _id:'sp4', title:'पं॰ पंकज धवरैय्या की यूपी के पूर्व CM को दो टूक — ब्राह्मणों के साथ अन्याय नहीं होने दूंगा',
    excerpt:'"जब ब्राह्मण युवकों को जेल भेजा गया तो सपा कार्यालय में पाखंडी बाबा का सत्कार हुआ..."',
    body:`<p>RSP राष्ट्रीय अध्यक्ष पं॰ पंकज धवरैय्या ने यूपी के पूर्व मुख्यमंत्री को खुली चुनौती दी और स्पष्ट किया कि ब्राह्मणों और सामान्य वर्ग के साथ किसी भी प्रकार का अन्याय बर्दाश्त नहीं किया जाएगा।</p><h3 style="font-family:Mukta,sans-serif;font-size:1.3rem;font-weight:800;color:#0A1628;margin:1.5rem 0 .75rem;">क्या बोले पं॰ धवरैय्या?</h3><p>"जब निर्दोष ब्राह्मण युवकों को जेल भेजा जा रहा था, उस वक्त सपा कार्यालय में पाखंडी बाबाओं का सत्कार हो रहा था। यह दोहरापन देश को बर्बाद कर रहा है।"</p><p>उन्होंने आगे कहा कि RSP गरीब आधारित आरक्षण के लिए लड़ेगा और जातीय राजनीति का विरोध करता रहेगा।</p>`,
    category:'राजनीति', author:'RSP Desk',
    img:'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEjxku7JhkbsNQ9tXl4Evv7WMKtWPOV5k8hYrzw8vBDsN_lScUIv27wFUVW6uoVsbPQsIhkOmI-MzhOz6mBCd4jQW9lpBUDtspNcCqGa2f6m0tCkr4F1IhLHAg9N0SVWTZngCdlsjAt8ZitSlqHFoBQZ8MRoAgyDmzcA8kGSHDQsAtpJ4BCzl2ULEjPsMLHH6c/w400/1001398014.jpg',
    createdAt: new Date('2025-06-27') }
];

// ── NEWS RENDERING ──
function renderNewsCard(p, featured=false) {
  const date = p.createdAt instanceof Date ? p.createdAt :
               (p.createdAt?.toDate ? p.createdAt.toDate() : new Date(p.createdAt || Date.now()));
  const dateStr = date.toLocaleDateString('en-IN', {day:'numeric', month:'short', year:'numeric'});
  return `<div class="news-card${featured?' news-featured':''}" onclick="openArticle('${p._id}')">
    <div class="news-img-wrap">
      <img class="news-img" src="${esc(safeUrl(p.img))}" alt="${esc(p.title)}" onerror="this.parentElement.style.display='none'">
    </div>
    <div class="news-body">
      <div class="news-cat">${esc(p.category||'समाचार')}</div>
      <div class="news-title">${esc(p.title)}</div>
      <div class="news-excerpt">${esc(p.excerpt||'')}</div>
      <div class="news-meta">
        <span>${dateStr} · ${esc(p.author||'RSP Desk')}</span>
        <span class="news-read">पूरा पढ़ें</span>
      </div>
    </div>
  </div>`;
}

async function renderHomeNews() {
  await loadPosts();
  const grid = document.getElementById('homeNewsGrid');
  if (!grid) return;
  const top = allPosts.slice(0, 5);
  grid.innerHTML = top.map((p, i) => renderNewsCard(p, i === 0)).join('');
}

async function renderAllNews() {
  await loadPosts();
  const grid = document.getElementById('allNewsGrid');
  if (!grid) return;
  grid.innerHTML = allPosts.map((p, i) => renderNewsCard(p, i === 0)).join('');
  const want = new URLSearchParams(location.search).get('p');
  if (want && allPosts.some(x => x._id === want)) openArticle(want);
}

window.playVideo = function(el) {
  const id = el.dataset.yt; if (!/^[\w-]{6,20}$/.test(id)) return;
  el.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0" title="${esc(el.dataset.title || 'RSP वीडियो')}" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy"></iframe>`;
  el.classList.add('playing');
};
window.openArticle = function(id) {
  const p = allPosts.find(x => x._id === id); if (!p) return;
  const date = p.createdAt instanceof Date ? p.createdAt :
               (p.createdAt?.toDate ? p.createdAt.toDate() : new Date(p.createdAt || Date.now()));
  document.getElementById('modalArtImg').src    = safeUrl(p.img);
  document.getElementById('modalArtCat').textContent    = p.category || 'समाचार';
  document.getElementById('modalArtDate').textContent   = '' + date.toLocaleDateString('en-IN', {day:'numeric', month:'long', year:'numeric'});
  document.getElementById('modalArtAuthor').textContent = (p.author || 'RSP Desk');
  document.getElementById('modalArtTitle').textContent  = p.title;
  const link = location.origin + '/news/?p=' + encodeURIComponent(p._id);
  document.getElementById('modalArtBody').innerHTML     = (window.DOMPurify ? DOMPurify.sanitize(p.body || '') : esc(p.body || '')) +
    `<div class="art-share"><strong>साझा करें:</strong>
      <a class="share-btn wa" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(p.title + ' ' + link)}">WhatsApp</a>
      <a class="share-btn" target="_blank" rel="noopener" href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(link)}">Facebook</a>
      <a class="share-btn" target="_blank" rel="noopener" href="https://twitter.com/intent/tweet?text=${encodeURIComponent(p.title)}&url=${encodeURIComponent(link)}">X</a></div>`;
  document.getElementById('modalArtBody').querySelectorAll('a[href]').forEach(a => { if (!a.closest('.art-share')) { a.target = '_blank'; a.rel = 'noopener'; } });
  if (location.pathname.startsWith('/news')) history.replaceState(null, '', '/news/?p=' + encodeURIComponent(p._id));
  document.title = p.title + ' | राष्ट्रीय सवर्ण परिषद्';
  openModal('articleModal');
};

// ── SLIDER ──
let slideIdx = 0;
let slideTimer;
const _reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
function startSlider() {
  clearInterval(slideTimer);
  if (_reduceMotion || (window._slideTotal || 0) < 2) return;
  slideTimer = setInterval(() => { if (!document.hidden) slideMove(1); }, 6000);
}
// swipe left / right on touch screens
(function(){
  const w = document.getElementById('sliderWrap'); if (!w) return;
  let x0 = null, y0 = null;
  w.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  w.addEventListener('touchend', e => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) slideMove(dx < 0 ? 1 : -1);
    x0 = null;
  }, { passive: true });
})();
window.slideMove = function(dir) {
  const total = window._slideTotal || document.querySelectorAll('.slide').length || 3;
  slideIdx = (slideIdx + dir + total) % total;
  goSlide(slideIdx);
};
window.goSlide = function(n) {
  slideIdx = n;
  document.querySelectorAll('.sl-dot').forEach((d,i) => d.classList.toggle('active', i===n));
  document.querySelectorAll('.slide').forEach((s,i) => s.classList.toggle('active', i===n));
  startSlider();
};
// startSlider() is called from applySliderToHomepage() after Firestore loads

// ── MOBILE MENU ──
window.toggleMenu = function() {
  const open = !document.getElementById('mobileMenu').classList.contains('open');
  document.getElementById('hamburger').classList.toggle('open', open);
  document.getElementById('hamburger').setAttribute('aria-expanded', open);
  const nav = document.querySelector('.navbar');
  if (nav) document.getElementById('mobileMenu').style.top = Math.max(0, nav.getBoundingClientRect().bottom) + 'px';
  document.getElementById('mobileMenu').classList.toggle('open', open);
  document.body.classList.toggle('menu-open', open);
};
window.closeMenu = function() {
  document.getElementById('hamburger').classList.remove('open');
  document.getElementById('hamburger').setAttribute('aria-expanded', 'false');
  document.getElementById('mobileMenu').classList.remove('open');
  document.body.classList.remove('menu-open');
};
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });
document.querySelectorAll('#mobileMenu a[href]').forEach(a => a.addEventListener('click', () => closeMenu()));
(function backToTop() {
  const b = document.getElementById('toTop'); if (!b) return;
  const f = () => b.classList.toggle('show', window.scrollY > 700);
  window.addEventListener('scroll', f, { passive: true }); f();
})();

// ── SCROLL REVEAL ──
function revealOnScroll() {
  document.querySelectorAll('.reveal, .reveal-l, .reveal-r').forEach(el => {
    if (el.getBoundingClientRect().top < window.innerHeight - 80) el.classList.add('visible');
  });
}
window.addEventListener('scroll', revealOnScroll, { passive: true });
revealOnScroll();

// ── NAV ──
function updateNav() {
  const li = !!currentUser, ia = currentUser && currentUser.role === 'admin';
  const iw = currentUser && ['writer','admin','pracharak','leader'].includes(currentUser.role);
  // Login + Join: hide when already logged in, show when not
  toggle('navLogin',    !li);
  toggle('navRegister', !li);
  toggle('mNavLogin',    !li);
  toggle('mNavRegister', !li);
  // Post-login items
  toggle('navUser',      li);
  toggle('navDashboard', li && !ia);
  toggle('navAdmin',     ia);
  toggle('navLogout',    li);
  toggle('mNavDashboard', li && !ia);
  toggle('mNavAdmin',     ia);
  toggle('mNavWriter',    iw && !ia);
  toggle('mNavLogout',    li);
  if (li) {
    document.getElementById('navAvatar').textContent = (currentUser.fname || '?')[0].toUpperCase();
    document.getElementById('navName').textContent   = currentUser.fname;
  }
}

window.showPage = function(name) {
  // Every section is its own page now. Same page → just scroll to top (protected pages re-check login).
  if (name === PAGE && !['dashboard','admin','writer'].includes(name)) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  location.href = PAGE_URL[name] || '/';
};
// old single-page links like rspbharat.org/#campaigns → the new page
(function legacyHash() {
  const h = location.hash.slice(1);
  if (PAGE === 'home' && PAGE_URL[h] && h !== 'home') location.replace(PAGE_URL[h]);
})();

// What each page needs once we know who is logged in
function authGate(kind) {
  const pg = document.getElementById('page-' + kind); if (!pg) return;
  pg.classList.add('hidden');
  let g = document.getElementById('authGate');
  if (!g) { g = document.createElement('section'); g.id = 'authGate'; g.className = 'gate'; pg.parentNode.insertBefore(g, pg); }
  const loggedIn = !!currentUser;
  const msg = kind === 'dashboard'
    ? ['अपने पैनल और पहचान पत्र के लिए लॉगिन करें', 'सदस्य पैनल में आपकी सदस्य संख्या, रेफ़रल लिंक और डाउनलोड करने योग्य पहचान पत्र मिलता है।']
    : kind === 'admin'
      ? [loggedIn ? 'यह पेज केवल एडमिन के लिए है' : 'एडमिन लॉगिन आवश्यक है', 'एडमिन पैनल केवल अधिकृत पदाधिकारियों के लिए है।']
      : [loggedIn ? 'लेखक अनुमति आवश्यक है' : 'लेखक लॉगिन आवश्यक है', 'केवल लेखक, प्रचारक, पदाधिकारी या एडमिन पोस्ट प्रकाशित कर सकते हैं।'];
  g.innerHTML = `<div class="wrap gate-box"><h1>${esc(msg[0])}</h1><p>${esc(msg[1])}</p><div class="gate-actions">` +
    (loggedIn ? `<a class="btn btn-primary btn-lg" href="/member/">मेरे पैनल पर जाएं</a>`
              : `<button class="btn btn-primary btn-lg" onclick="openModal('${kind === 'writer' ? 'writerLoginModal' : 'loginModal'}')">लॉगिन करें</button>` +
                (kind === 'dashboard' ? `<button class="btn btn-ghost btn-lg" onclick="openModal('registerModal')">निःशुल्क सदस्य बनें</button>` : '')) +
    `</div></div>`;
}
function pageAuthReady() {
  if (PAGE === 'dashboard') {
    if (currentUser) renderDashboard(); else { authGate('dashboard'); openModal('loginModal'); }
  } else if (PAGE === 'admin') {
    if (currentUser && currentUser.role === 'admin') { showAdminDiagnostic(); loadAllMembers().then(() => { renderAdminOverview(); renderAdminPosts(); }); }
    else authGate('admin');
  } else if (PAGE === 'writer') {
    if (currentUser && ['writer','admin','pracharak','leader'].includes(currentUser.role)) { currentWriter = currentUser; renderWriterPanel(); }
    else authGate('writer');
  }
}

window.logout = async function() {
  await signOut(auth); currentUser = null; updateNav(); window.showPage('home');
  showToast('Logged out successfully');
};
window.writerLogout = function() { currentWriter = null; window.showPage('home'); };

// ── AUTH STATE ──
onAuthStateChanged(auth, async fireUser => {
  if (fireUser) {
    currentUser = await fetchMyMember(fireUser);
    updateNav(); if (PAGE === 'home') updateHeroStats();
  } else { currentUser = null; updateNav(); }
  pageAuthReady();
});

// ── LOGIN ──
window.doLogin = async function() {
  const id   = document.getElementById('login_id').value.trim();
  const pass = document.getElementById('login_pass').value;
  if (!id || !pass) { showToast('Enter credentials', 'error'); return; }
  // ── Rate limit ──
  if (_loginState.attempts >= 5 && Date.now() - _loginState.lastAttempt < 60000) {
    showToast('Too many attempts. Please wait 1 minute.', 'error'); return;
  }
  _loginState.attempts++; _loginState.lastAttempt = Date.now();
  showToast('Logging in...');
  try {
    // Targeted query — no full collection fetch
    const lk = await lookupLogin(id);
    if (!lk) { showToast('Invalid ID or password', 'error'); return; }
    const cred = await signInWithEmailAndPassword(auth, lk.email, pass);
    const m = await fetchMyMember(cred.user);
    if (!m) { await signOut(auth); showToast('Account record not found. Contact admin.', 'error'); return; }
    currentUser = m; closeModal('loginModal'); document.getElementById('login_pass').value = '';
    if (PAGE === 'dashboard') { location.reload(); return; }
    _loginState.attempts = 0; // reset on success
    showToast('Welcome back, ' + m.fname + '! 🙏', 'success');
    updateNav();
    if (m.role === 'admin') window.showPage('admin'); else window.showPage('dashboard');
  } catch(e) { showToast('Invalid ID or password', 'error'); }
};

// ── WRITER LOGIN ──
window.doWriterLogin = async function() {
  const id   = document.getElementById('wlogin_id').value.trim();
  const pass = document.getElementById('wlogin_pass').value;
  if (!id || !pass) { showToast('Enter credentials', 'error'); return; }
  // ── Rate limit ──
  if (_loginState.attempts >= 5 && Date.now() - _loginState.lastAttempt < 60000) {
    showToast('Too many attempts. Please wait 1 minute.', 'error'); return;
  }
  _loginState.attempts++; _loginState.lastAttempt = Date.now();
  showToast('Logging in...');
  try {
    // Targeted query — no full collection fetch
    const lk = await lookupLogin(id);
    if (!lk) { showToast('Invalid ID or password', 'error'); return; }
    const cred = await signInWithEmailAndPassword(auth, lk.email, pass);
    const m = await fetchMyMember(cred.user);
    if (!m || !['writer','admin','pracharak','leader'].includes(m.role)) {
      currentUser = m; updateNav();
      showToast('You do not have writer access. Contact admin.', 'error'); return;
    }
    currentWriter = m; currentUser = m; closeModal('writerLoginModal'); document.getElementById('wlogin_pass').value = '';
    _loginState.attempts = 0;
    showToast('Welcome, ' + m.fname + '! ✍️', 'success');
    updateNav(); window.showPage('writer');
  } catch(e) { showToast('Invalid ID or password', 'error'); }
};

// ── REGISTER ──
window.doRegister = async function() {
  const fname = document.getElementById('reg_fname').value.trim();
  const lname = document.getElementById('reg_lname').value.trim();
  const phone = document.getElementById('reg_phone').value.trim();
  const email = document.getElementById('reg_email').value.trim().toLowerCase();
  const state = document.getElementById('reg_state').value.trim();
  const city  = document.getElementById('reg_city').value.trim();
  const ref   = document.getElementById('reg_ref').value.trim().toUpperCase();
  const pass  = document.getElementById('reg_pass').value;
  const pass2 = document.getElementById('reg_pass2').value;
  if (!fname||!lname||!phone||!email||!state||!pass) { showToast('कृपया सभी आवश्यक जानकारी भरें', 'error'); return; }
  if (!document.getElementById('reg_consent').checked) { showToast('आगे बढ़ने के लिए आयु व सहमति वाले बॉक्स पर टिक करें', 'error'); return; }
  if (!/^[0-9+]{10,15}$/.test(phone)) { showToast('Enter valid 10-digit phone', 'error'); return; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { showToast('Enter a valid email', 'error'); return; }
  if (pass.length < 8) { showToast('Password must be at least 8 characters', 'error'); return; }
  if (pass !== pass2) { showToast('Passwords do not match', 'error'); return; }
  showToast('Creating account...');
  try {
    if (await lookupLogin(phone)) { showToast('Phone already registered', 'error'); return; }
    let refBy = null;
    if (ref) {
      if (!(await lookupLogin(ref))) { showToast('Referral code not found', 'error'); return; }
      refBy = ref;
    }
    // 1) Create the login first (rules require a signed-in user for everything below)
    const cred = await createUserWithEmailAndPassword(auth, email, pass);
    // 2) Atomic counter to avoid duplicate IDs
    const counterRef = doc(db, 'meta', 'memberCounter');
    let memberId;
    await runTransaction(db, async (transaction) => {
      const counterDoc = await transaction.get(counterRef);
      const current = counterDoc.exists() ? counterDoc.data().count : 1000;
      memberId = 'RSP-' + (current + 1);
      transaction.update(counterRef, { count: current + 1 });
    });
    // 3) Write all records in ONE batch so the server rules can cross-check them
    const md = { id:memberId, fname, lname, phone, email, state, city,
      role:'member', referredBy:refBy, joinDate:new Date().toISOString(), status:'active', uid:cred.user.uid,
      consentAt:new Date().toISOString(), consentVersion:'2026-11' };
    const b = writeBatch(db);
    b.set(doc(db, 'members', memberId), md);
    b.set(doc(db, 'roles', cred.user.uid), { memberId, role:'member' });
    b.set(doc(db, 'publicProfiles', memberId), { id:memberId, fname, lname, state, joinDate:md.joinDate, referredBy:refBy });
    b.set(doc(db, 'lookup', memberId), { email, memberId });
    b.set(doc(db, 'lookup', phone),    { email, memberId });
    await b.commit();
    currentUser = md; closeModal('registerModal');
    ['reg_pass','reg_pass2'].forEach(i => document.getElementById(i).value = '');
    showToast('Welcome to RSP Bharat, ' + fname + '! 🇮🇳', 'success');
    updateNav(); window.showPage('dashboard');
  } catch(e) {
    if (e.code === 'auth/email-already-in-use') showToast('Email already registered', 'error');
    else if (e.code === 'auth/weak-password') showToast('Password is too weak', 'error');
    else { console.error(e); showToast('Registration failed. Please try again.', 'error'); }
  }
};

// ── ADMIN ADD MEMBER ──
window.adminAddMember = async function() {
  const fname = document.getElementById('af_fname').value.trim();
  const lname = document.getElementById('af_lname').value.trim();
  const phone = document.getElementById('af_phone').value.trim();
  const email = document.getElementById('af_email').value.trim().toLowerCase();
  const state = document.getElementById('af_state').value.trim();
  const city  = document.getElementById('af_city').value.trim();
  const ref   = document.getElementById('af_ref').value.trim().toUpperCase();
  const role  = document.getElementById('af_role').value;
  const pass  = document.getElementById('af_pass').value;
  const pass2 = document.getElementById('af_pass2').value;
  if (!fname||!lname||!phone||!email||!state||!pass) { showToast('Fill required fields', 'error'); return; }
  if (pass !== pass2) { showToast('Passwords do not match', 'error'); return; }
  showToast('Adding member...');
  try {
    if (!currentUser || currentUser.role !== 'admin') { showToast('Access denied', 'error'); return; }
    if (pass.length < 8) { showToast('Password must be at least 8 characters', 'error'); return; }
    if (await lookupLogin(phone)) { showToast('Phone already registered', 'error'); return; }
    let refBy = null;
    if (ref) {
      if (!(await lookupLogin(ref))) { showToast('Referral ID not found','error'); return; }
      refBy = ref;
    }
    const counterRef = doc(db, 'meta', 'memberCounter');
    let memberId;
    await runTransaction(db, async (transaction) => {
      const counterDoc = await transaction.get(counterRef);
      const current = counterDoc.exists() ? counterDoc.data().count : 1000;
      memberId = 'RSP-' + (current + 1);
      transaction.set(counterRef, { count: current + 1 });
    });
    // Create the login on the SECONDARY auth instance, so the admin stays signed in
    const cred = await createUserWithEmailAndPassword(secondaryAuth, email, pass);
    const newUid = cred.user.uid;
    await signOut(secondaryAuth);
    const md = { id:memberId, fname, lname, phone, email, state, city, role,
      referredBy:refBy, joinDate:new Date().toISOString(), status:'active', uid:newUid };
    const b = writeBatch(db);
    b.set(doc(db,'members',memberId), md);
    b.set(doc(db,'roles',newUid), { memberId, role });
    b.set(doc(db,'publicProfiles',memberId), { id:memberId, fname, lname, state, joinDate:md.joinDate, referredBy:refBy });
    b.set(doc(db,'lookup',memberId), { email, memberId });
    b.set(doc(db,'lookup',phone),    { email, memberId });
    await b.commit();
    allMembers.push(md);
    showToast('Member ' + memberId + ' added! ✓ (Ask them to login with their email & password)', 'success');
    ['af_fname','af_lname','af_phone','af_email','af_state','af_city','af_ref','af_pass','af_pass2'].forEach(id => document.getElementById(id).value='');
    renderAdminOverview(); renderAdminMembers();
  } catch(e) {
    if (e.code==='auth/email-already-in-use') showToast('Email already in use','error');
    else showToast('Error: '+e.message,'error');
  }
};

// ── SECURITY MIGRATION (admin, run once after publishing new rules) ──
window.showAdminDiagnostic = function() {
  const box = document.getElementById('adminDiag'); if (!box) return;
  const uid = auth.currentUser ? auth.currentUser.uid : '(not signed in)';
  const prob = window._roleProblem || '';
  const denied = window._membersError === 'permission-denied';
  const fallback = !!(currentUser && currentUser._roleFallback);
  if (!fallback && !denied && !prob.startsWith('member-missing')) { box.classList.add('hidden'); return; }
  let why = 'Firebase does not recognise this account as admin yet.';
  if (prob === 'no-role-doc') why = 'There is no document for this account in the <b>roles</b> collection.';
  else if (prob.startsWith('member-missing:')) why = 'Your roles document points to member <b>' + esc(prob.split(':')[1]) + '</b>, but no such document exists in <b>members</b>. Check the memberId spelling, for example RSP-1001.';
  else if (prob.startsWith('role-read-failed')) why = 'The roles document could not be read. Make sure the new rules are published.';
  else if (denied && !fallback) why = 'Your roles document exists, but its <b>role</b> field is not exactly <code>admin</code> (lowercase, no spaces), or the new rules are not published.';
  box.classList.remove('hidden');
  box.innerHTML = '<strong>⚠️ Admin access is not active in the database.</strong> ' + why +
    '<ol style="margin:.6rem 0 .6rem 1.2rem;line-height:1.9">' +
    '<li>Firebase console → <b>Firestore Database</b> → collection <b>roles</b> (create it if missing).</li>' +
    '<li>Add document. <b>Document ID</b> must be exactly: <code style="background:#fff;padding:.1rem .4rem;border-radius:4px;user-select:all">' + esc(uid) + '</code> ' +
    '<button class="btn btn-sm btn-ghost" data-uid="' + esc(uid) + '" onclick="navigator.clipboard.writeText(this.dataset.uid);this.textContent=\'Copied ✓\'">Copy</button></li>' +
    '<li>Field <code>role</code> (type string) = <code>admin</code>, and field <code>memberId</code> (type string) = <code>' + esc((currentUser && currentUser.id) || 'RSP-XXXX') + '</code></li>' +
    '<li>Firestore → <b>Rules</b> must show the new rules (they begin with “RSP Bharat — SECURE”) and be <b>Published</b>.</li>' +
    '<li>Log out, log in again, then click <b>Run migration</b>.</li></ol>';
};

window.runSecurityMigration = async function() {
  if (!currentUser || currentUser.role !== 'admin') { showToast('Admin only', 'error'); return; }
  let s;
  try { s = await getDocs(collection(db,'members')); }
  catch (e) {
    window._membersError = e.code || e.message; showAdminDiagnostic();
    alert('Migration could not start: ' + (e.code || e.message) + '\n\nSee the yellow box at the top of the admin panel for how to fix it.');
    return;
  }
  if (s.empty) { alert('No member records were found in the "members" collection.'); return; }

  const priv = s.docs.map(d => d.data()).filter(m => m.role && m.role !== 'member');
  const list = priv.map(m => `${m.id} ${m.fname||''} ${m.lname||''} → ${m.role}`).join('\n') || '(none)';
  if (!confirm('These members have special roles and will KEEP them:\n\n' + list +
     '\n\nUnder the old rules anyone could edit roles. If any of these look wrong, press Cancel, fix them in the Firebase console first.\n\nContinue?')) return;
  showToast('Migrating... please wait');
  let ok = 0, skipped = [];
  for (const d of s.docs) {
    const m = d.data(); const id = m.id || d.id;
    if (!m.uid || !m.email) { skipped.push(id); continue; }
    const email = String(m.email).toLowerCase();
    const b = writeBatch(db);
    const role = ['member','writer','pracharak','leader','admin'].includes(m.role) ? m.role : 'member';
    b.set(doc(db,'roles',m.uid), { memberId:id, role });
    b.set(doc(db,'publicProfiles',id), { id, fname:m.fname||'', lname:m.lname||'', state:m.state||'',
                                         joinDate:m.joinDate||'', referredBy:m.referredBy||null });
    b.set(doc(db,'lookup',id), { email, memberId:id });
    if (m.phone) b.set(doc(db,'lookup',String(m.phone).replace(/\s+/g,'')), { email, memberId:id });
    try { await b.commit(); ok++; } catch(e) { skipped.push(id + ' (' + e.code + ')'); }
  }
  alert('Migration done. Updated: ' + ok + (skipped.length ? '\nSkipped (no uid/email or error): ' + skipped.join(', ') : ''));
};

// Admin: change a member's role (server rules allow only admins to do this)
window.setMemberRole = async function(id, role) {
  if (!['member','writer','pracharak','leader','admin'].includes(role)) return;
  const m = allMembers.find(x => x.id === id); if (!m || !m.uid) { showToast('Member has no login uid', 'error'); return; }
  const b = writeBatch(db);
  b.update(doc(db,'members',id), { role });
  b.set(doc(db,'roles',m.uid), { memberId:id, role });
  await b.commit(); m.role = role; showToast('Role updated ✓', 'success'); renderAdminMembers();
};

// ── NETWORK ──
function getDirectRefs(id) { return allMembers.filter(m => m.referredBy === id); }
function getNetwork(id, d=0, max=8) {
  if (d >= max) return [];
  const dir = getDirectRefs(id); let all = [...dir];
  dir.forEach(m => { all = all.concat(getNetwork(m.id, d+1, max)); });
  return all;
}

// ── DASHBOARD ──
async function renderDashboard() {
  const u = currentUser; if (!u) { window.showPage('home'); return; }
  await loadAllMembers();
  const dr = getDirectRefs(u.id), net = getNetwork(u.id);
  document.getElementById('dashName').textContent    = u.fname + ' ' + u.lname;
  document.getElementById('dashMemberId').textContent = u.id;
  document.getElementById('dashJoinDate').textContent = new Date(u.joinDate).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'});
  document.getElementById('dashTotalRefs').textContent  = dr.length;
  document.getElementById('dashDirectRefs').textContent = dr.length;
  document.getElementById('dashNetworkSize').textContent = net.length;
  document.getElementById('dashStatus').textContent = u.status === 'active' ? 'सक्रिय' : 'प्रतीक्षारत';
  const base = window.location.origin + '/';
  document.getElementById('dashRefLink').textContent = base + '?ref=' + u.id;
  const wa = document.getElementById('dashWaShare');
  if (wa) wa.href = 'https://wa.me/?text=' + encodeURIComponent('राष्ट्रीय सवर्ण परिषद् से निःशुल्क जुड़ें और अपना सदस्य पहचान पत्र पाएं: ' + base + '?ref=' + u.id);
  renderMyCard();
  document.getElementById('refCountBadge').textContent = dr.length;
  const tb = document.getElementById('dashRefTable');
  tb.innerHTML = dr.length === 0
    ? '<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:2rem;">अभी कोई रेफ़रल नहीं। अपनी लिंक साझा करें।</td></tr>'
    : dr.map(m => `<tr>
        <td><div style="display:flex;align-items:center;gap:.6rem;"><div class="tree-avatar" style="width:30px;height:30px;font-size:.75rem;">${esc(m.fname[0])}</div>${esc(m.fname)} ${esc(m.lname)}</div></td>
        <td style="font-family:monospace;font-size:.82rem;">${esc(m.id)}</td>
        <td>${esc(m.state)}</td>
        <td>${new Date(m.joinDate).toLocaleDateString('en-IN')}</td>
        <td>${getDirectRefs(m.id).length}</td>
      </tr>`).join('');
  document.getElementById('dashProfile').innerHTML = `
    <div><div class="text-gray">नाम</div><div class="bold">${esc(u.fname)} ${esc(u.lname)}</div></div>
    <div><div class="text-gray">मोबाइल</div><div class="bold">${esc(u.phone)}</div></div>
    <div><div class="text-gray">ईमेल</div><div class="bold">${esc(u.email||'—')}</div></div>
    <div><div class="text-gray">राज्य</div><div class="bold">${esc(u.state)}</div></div>
    <div><div class="text-gray">शहर</div><div class="bold">${esc(u.city||'—')}</div></div>
    <div><div class="text-gray">पद</div><div class="bold">${esc((ROLE_LABEL[u.role]||ROLE_LABEL.member)[0])}</div></div>
    <div><div class="text-gray">सदस्य संख्या</div><div class="bold">${esc(u.id)}</div></div>
    <div><div class="text-gray">किसके द्वारा जुड़े</div><div class="bold">${esc(u.referredBy||'Direct Join')}</div></div>`;
}

window.copyReferralLink = function() {
  const link = document.getElementById('dashRefLink').textContent;
  navigator.clipboard.writeText(link).then(() => {
    const b = document.getElementById('copyBtn');
    b.textContent = 'कॉपी हो गया ✓'; b.classList.add('copied');
    setTimeout(() => { b.textContent = 'कॉपी करें'; b.classList.remove('copied'); }, 2000);
  });
};

// ── ADMIN ──
window.switchAdminTab = function(tab, el) {
  document.querySelectorAll('.admin-sidebar-item').forEach(i => i.classList.remove('active'));
  el.classList.add('active');
  document.querySelectorAll('.admin-section').forEach(s => s.classList.remove('active'));
  document.getElementById('admin-' + tab).classList.add('active');
  if (tab === 'overview') renderAdminOverview();
  if (tab === 'members')  { loadAllMembers().then(renderAdminMembers); }
  if (tab === 'posts')    renderAdminPosts();
  if (tab === 'polls')    loadAdminPolls();
  if (tab === 'idcard')   { loadAllMembers().then(renderIdCardMemberList); }
  if (tab === 'slider')   renderAdminSlider();
};

function renderAdminOverview() {
  const m = allMembers.filter(x => x.role !== 'admin');
  document.getElementById('adminTotalMembers').textContent = m.length;
  document.getElementById('adminActiveToday').textContent  = m.filter(x => getDirectRefs(x.id).length > 0).length;
  const now = new Date();
  document.getElementById('adminThisMonth').textContent = m.filter(x => {
    const d = new Date(x.joinDate); return d.getMonth()===now.getMonth() && d.getFullYear()===now.getFullYear();
  }).length;
  document.getElementById('adminStates').textContent = new Set(m.map(x => x.state)).size;
  const rec = [...m].sort((a,b) => new Date(b.joinDate)-new Date(a.joinDate)).slice(0,10);
  document.getElementById('adminRecentTable').innerHTML = rec.map(x =>
    `<tr><td><div style="display:flex;align-items:center;gap:.5rem;"><div class="tree-avatar" style="width:28px;height:28px;font-size:.72rem;">${esc(x.fname[0])}</div>${esc(x.fname)} ${esc(x.lname)}</div></td><td style="font-family:monospace;font-size:.8rem;">${esc(x.id)}</td><td>${esc(x.phone)}</td><td>${esc(x.state)}</td><td>${esc(x.referredBy||'Direct')}</td><td>${new Date(x.joinDate).toLocaleDateString('en-IN')}</td></tr>`
  ).join('') || '<tr><td colspan="6" style="text-align:center;color:var(--gray);padding:2rem;">No members yet</td></tr>';
  const top = [...m].map(x=>({...x,refs:getDirectRefs(x.id).length,net:getNetwork(x.id).length})).filter(x=>x.refs>0).sort((a,b)=>b.refs-a.refs).slice(0,8);
  document.getElementById('adminTopReferrers').innerHTML = top.map(x =>
    `<tr><td><div style="display:flex;align-items:center;gap:.5rem;"><div class="tree-avatar" style="width:28px;height:28px;font-size:.72rem;">${esc(x.fname[0])}</div>${esc(x.fname)} ${esc(x.lname)}</div></td><td style="font-family:monospace;font-size:.8rem;">${esc(x.id)}</td><td><strong>${x.refs}</strong></td><td>${x.net}</td></tr>`
  ).join('') || '<tr><td colspan="4" style="text-align:center;color:var(--gray);padding:2rem;">No referrals yet</td></tr>';
}

function renderAdminMembers() {
  document.getElementById('adminMembersTable').innerHTML = allMembers.map(m =>
    `<tr><td><div style="display:flex;align-items:center;gap:.5rem;"><div class="tree-avatar" style="width:28px;height:28px;font-size:.72rem;">${esc(m.fname[0])}</div>${esc(m.fname)} ${esc(m.lname)}</div></td><td style="font-family:monospace;font-size:.8rem;">${esc(m.id)}</td><td>${esc(m.phone)}</td><td>${esc(m.state||'—')}</td><td>${esc(m.city||'—')}</td><td>${esc(m.referredBy||'—')}</td><td>${getDirectRefs(m.id).length}</td><td><span class="badge ${m.role==='admin'?'badge-admin':'badge-active'}">${esc(m.role)}</span></td><td><div class="action-btns"><button class="btn btn-sm" style="background:var(--light-gray);color:var(--navy);" onclick="viewMember('${esc(m.id)}')">View</button>${m.role!=='admin'?`<button class="btn btn-sm btn-danger" onclick="deleteMember('${esc(m.id)}')">Del</button>`:''}</div></td></tr>`
  ).join('');
}

async function renderAdminPosts() {
  await loadPosts();
  document.getElementById('adminPostsTable').innerHTML = allPosts.map(p => {
    const date = p.createdAt instanceof Date ? p.createdAt : (p.createdAt?.toDate ? p.createdAt.toDate() : new Date(p.createdAt||Date.now()));
    return `<tr><td>${esc(p.title)}</td><td>${esc(p.author||'RSP Desk')}</td><td>${esc(p.category||'समाचार')}</td><td>${date.toLocaleDateString('en-IN')}</td><td>${p._id.startsWith('sp')?'<span style="color:var(--gray);font-size:.78rem;">Static</span>':`<button class="btn btn-sm btn-danger" onclick="adminDeletePost('${p._id}')">Delete</button>`}</td></tr>`;
  }).join('') || '<tr><td colspan="5" style="text-align:center;color:var(--gray);padding:2rem;">No posts yet</td></tr>';
}

window.adminDeletePost = async function(id) {
  if (!confirm('Delete this post?')) return;
  try { await deleteDoc(doc(db,'posts',id)); await loadPosts(); renderAdminPosts(); showToast('Post deleted'); }
  catch(e) { showToast('Error: '+e.message,'error'); }
};

window.filterMembers = function() {
  const q = document.getElementById('memberSearch').value.toLowerCase();
  document.querySelectorAll('#adminMembersTable tr').forEach(r => { r.style.display = r.textContent.toLowerCase().includes(q) ? '' : 'none'; });
};

window.viewMember = function(id) {
  const m = allMembers.find(x => x.id === id); if (!m) return;
  const refs = getDirectRefs(id), net = getNetwork(id);
  document.getElementById('viewMemberContent').innerHTML = `
    <div class="member-id-box"><div class="tree-avatar" style="width:48px;height:48px;font-size:1.2rem;">${esc(m.fname[0])}</div><div><div style="font-weight:700;font-size:1.1rem;">${esc(m.fname)} ${esc(m.lname)}</div><div class="member-id">${esc(m.id)}</div></div></div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:.7rem;font-size:.86rem;margin-bottom:1rem;">
      <div><div class="text-gray">Phone</div><div class="bold">${esc(m.phone)}</div></div>
      <div><div class="text-gray">Email</div><div class="bold">${esc(m.email||'—')}</div></div>
      <div><div class="text-gray">State</div><div class="bold">${esc(m.state)}</div></div>
      <div><div class="text-gray">Role</div><div class="bold">${esc(cap(m.role))}</div></div>
      <div><div class="text-gray">Referred By</div><div class="bold" style="font-family:monospace;">${esc(m.referredBy||'Direct')}</div></div>
      <div><div class="text-gray">Joined</div><div class="bold">${new Date(m.joinDate).toLocaleDateString('en-IN')}</div></div>
      <div><div class="text-gray">Direct Refs</div><div class="bold text-saffron">${refs.length}</div></div>
      <div><div class="text-gray">Full Network</div><div class="bold text-success">${net.length}</div></div>
    </div>
    ${refs.length>0?`<div style="font-size:.8rem;font-weight:700;color:var(--gray);margin-bottom:.5rem;">DIRECT REFERRALS</div>${refs.map(r=>`<div class="tree-item"><div class="tree-avatar" style="width:26px;height:26px;font-size:.72rem;">${esc(r.fname[0])}</div><div class="tree-info"><strong>${esc(r.fname)} ${esc(r.lname)}</strong><small>${esc(r.id)} · ${esc(r.state)}</small></div></div>`).join('')}`:''}`;
  openModal('viewMemberModal');
};

window.deleteMember = async function(id) {
  if (!confirm('Delete member?')) return;
  try {
    const m = allMembers.find(x => x.id === id);
    const b = writeBatch(db);
    b.delete(doc(db,'members',id));
    b.delete(doc(db,'publicProfiles',id));
    b.delete(doc(db,'lookup',id));
    if (m && m.phone) b.delete(doc(db,'lookup',m.phone));
    if (m && m.uid)   b.delete(doc(db,'roles',m.uid));
    await b.commit();
    await loadAllMembers(); renderAdminMembers(); showToast('Member deleted');
  } catch(e) { showToast('Delete failed: ' + (e.code||e.message), 'error'); }
};

window.buildTree = function() {
  const q = document.getElementById('treeSearch').value.trim().toUpperCase();
  let root;
  if (q) { root = allMembers.find(m => m.id===q || (m.fname+' '+m.lname).toUpperCase().includes(q)); if (!root) { showToast('Not found','error'); return; } }
  function rtn(m, d) {
    const ch = getDirectRefs(m.id);
    return `<div class="tree-item"><div class="tree-avatar">${esc(m.fname[0])}</div><div class="tree-info"><strong>${esc(m.fname)} ${esc(m.lname)}</strong><small>${esc(m.id)} · ${esc(m.state)} · ${ch.length} refs</small></div><span class="badge ${m.role==='admin'?'badge-admin':'badge-active'}" style="margin-left:auto;">${esc(m.role)}</span></div>${ch.length>0&&d<5?`<div class="tree-node">${ch.map(c=>rtn(c,d+1)).join('')}</div>`:''}`;
  }
  const out = document.getElementById('treeOutput');
  out.innerHTML = root ? `<div class="tree-node-root">${rtn(root,0)}</div>`
    : allMembers.filter(m=>!m.referredBy).map(m=>`<div class="tree-node-root">${rtn(m,0)}</div>`).join('');
};

window.exportCSV = function() {
  const h = ['Member ID','First Name','Last Name','Phone','Email','State','City','Role','Referred By','Joined','Network Size'];
  const rows = allMembers.map(m => [m.id,m.fname,m.lname,m.phone,m.email||'',m.state,m.city||'',m.role,m.referredBy||'Direct',new Date(m.joinDate).toLocaleDateString('en-IN'),getNetwork(m.id).length]);
  const csv = [h,...rows].map(r=>r.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv],{type:'text/csv'}));
  a.download = 'rsp_members_'+new Date().toISOString().slice(0,10)+'.csv'; a.click();
};

window.saveSettings = function() { showToast('Settings saved', 'success'); };

window.copySliderRules = function() {
  const text = document.getElementById('sliderRulesCode').textContent;
  navigator.clipboard.writeText(text).then(() => showToast('Rules copied! Firebase console में paste करें ✓', 'success'));
};

// ══════════════════════════════════════
// ── SLIDER MANAGER ──
// ══════════════════════════════════════

// Default slides (initial state)
let sliderData = [
  { img:'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEhdVYoQNK6S8KDpiBe6hq9ZrVQR3rrI-_xvzBiX5146pdvBVmJPo0lcweQQsHLOJ_Z0MTEI5DhmSf49hZJrVblyNOt_l6FS-IsQmDb37-KMNR9ts2dkUO8WRN-yCrAJRntF-3pbG1vYsuR5Ifbr3IaVfHywGRLR4vK4xv5PdO8lNOyC2j8UMAk4wJy-O28/s1080/WhatsApp%20Image%202024-09-29%20at%2010.15.29%20PM%20(1).jpeg', tag:'🇮🇳 राष्ट्रीय आंदोलन', title:'जातीय आरक्षण के विरुद्ध एक सशक्त आवाज़', desc:'गरीब आधारित आरक्षण के समर्थक — भ्रष्टाचार मुक्त, जातीय कानून मुक्त भारत के लिये।', btn:'🤝 सदस्य बनें अभी', action:'register' },
  { img:'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEgNSraCEMGvpbznAgswnCE9Gdtd0WmCKkJAvNJaH7P-NMJghyeTlB0GB9BULpEjBW5BbNUTxQPDfcP3LiC6msP_P-Fjq7EHKJHqUwTWj-Ir7NJGHJEnHAg9N0SVWTZngCdlsjAt8ZitSlqHFoBQZ8MRoAgyDmzcA8kGSHDQsAtpJ4BCzl2ULEjPsMLHH6c/s1040/241251243_390586905997671_6663704367351242086_n.jpg', tag:'📢 Pracharak Program', title:'RSP प्रचारक बनिये — ₹15,000 प्रतिमाह कमाएं', desc:'देशभक्त हैं? RSP Bharat के Pracharak बनें और आंदोलन का हिस्सा बनकर आय अर्जित करें।', btn:'अभी आवेदन करें →', action:'register' },
  { img:'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEiib56AvJzBrhI_1mpypyAYzohuLaolP3oweuIaRNytALthHTxDAorO8xY_W37SthFVlEPZV19n2Wmr-WKv4-D9BbStegFvLRNvXFvgBgAkr4b2pe1MV3n8cyScV0ELzdq6u2a_i5OFKlkG6PtPbTybxDiVKlA6ECLaVM45Fqe9_jzwLGNI9M3scjnsqGM/s1280/434565665_937771318349160_9137610193996052721_n.jpg', tag:'🇮🇳 राष्ट्रीय एकता', title:'28+ राज्यों में फैला राष्ट्रीय संगठन', desc:'जातीय भेदभाव के विरुद्ध आवाज़ उठाएं। गरीब आधारित आरक्षण के लिये RSP के साथ खड़े हों।', btn:'🤝 आज ही जुड़ें', action:'register' }
];

// Load from localStorage if saved — REMOVED: now using Firestore for cross-device sync
// (function() {
//   try { const s = localStorage.getItem('rspSliderData'); if(s) sliderData = JSON.parse(s); } catch(e){}
// })();

// ── Load slider from Firestore on page load ──
async function loadSliderFromFirestore() {
  try {
    const snap = await getDocs(collection(db, 'siteSlider'));
    if (!snap.empty) {
      // Sort by 'order' field
      const rows = snap.docs.map(d => ({...d.data(), _id: d.id})).sort((a,b) => (a.order||0)-(b.order||0));
      if (rows.length > 0) {
        sliderData = rows;
      }
    }
  } catch(e) {
    // If Firestore fails, default sliderData is used
  } finally {
    // Always render slider (from Firestore or default fallback)
    applySliderToHomepage();
    // Hide page loader after slider is ready
    setTimeout(() => {
      const loader = document.getElementById('pageLoader');
      if (loader) loader.classList.add('hidden');
    }, 400);
  }
}
if (PAGE === 'home') loadSliderFromFirestore();

function renderAdminSlider() {
  const list = document.getElementById('adminSlideList');
  if(!list) return;
  document.getElementById('slideCountBadge').textContent = sliderData.length;
  list.innerHTML = sliderData.map((sl, i) => `
    <div style="background:#fff;border:1.5px solid #e8eaed;border-radius:14px;padding:1rem;display:flex;gap:1rem;align-items:flex-start;box-shadow:0 2px 10px rgba(0,0,0,.05);">
      <img src="${esc(safeUrl(sl.img))}" style="width:120px;height:76px;object-fit:cover;border-radius:8px;flex-shrink:0;background:var(--light-gray);" onerror="this.style.background='#ddd';this.style.display='flex'">
      <div style="flex:1;min-width:0;">
        <div style="display:flex;align-items:center;gap:.5rem;margin-bottom:.4rem;">
          <span style="background:rgba(255,107,0,.1);color:var(--saffron);font-size:.72rem;font-weight:700;padding:.2rem .7rem;border-radius:50px;">${esc(sl.tag||'No Tag')}</span>
          <span style="font-size:.72rem;color:var(--gray);">Slide ${i+1}</span>
        </div>
        <div style="font-family:'Mukta',sans-serif;font-weight:700;font-size:.92rem;color:var(--navy);margin-bottom:.25rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(sl.title)}</div>
        <div style="font-size:.78rem;color:var(--gray);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(sl.desc||'')}</div>
      </div>
      <div style="display:flex;flex-direction:column;gap:.4rem;flex-shrink:0;">
        ${i>0?`<button class="btn btn-sm" style="background:var(--light-gray);color:var(--navy);padding:.35rem .7rem;" onclick="moveSlide(${i},-1)">⬆️</button>`:'<div style="height:30px;"></div>'}
        ${i<sliderData.length-1?`<button class="btn btn-sm" style="background:var(--light-gray);color:var(--navy);padding:.35rem .7rem;" onclick="moveSlide(${i},1)">⬇️</button>`:'<div style="height:30px;"></div>'}
        <button class="btn btn-sm btn-danger" onclick="removeSlide(${i})" style="padding:.35rem .7rem;">🗑️</button>
      </div>
    </div>
  `).join('');
}

window.moveSlide = function(i, dir) {
  const ni = i + dir;
  if(ni<0||ni>=sliderData.length) return;
  [sliderData[i], sliderData[ni]] = [sliderData[ni], sliderData[i]];
  renderAdminSlider();
  document.getElementById('slideSaveMsg').textContent = '⚠️ Changes अभी save नहीं हुई — Save button दबाएं';
  document.getElementById('slideSaveMsg').style.color = 'var(--saffron)';
};

window.removeSlide = function(i) {
  if(!confirm('इस slide को हटाएं?')) return;
  sliderData.splice(i, 1);
  renderAdminSlider();
  document.getElementById('slideSaveMsg').textContent = '⚠️ Changes अभी save नहीं हुई — Save button दबाएं';
  document.getElementById('slideSaveMsg').style.color = 'var(--saffron)';
};

window.addSlide = function() {
  const img = document.getElementById('sl_imgurl').value.trim();
  const tag = document.getElementById('sl_tag').value.trim();
  const title = document.getElementById('sl_title').value.trim();
  const desc = document.getElementById('sl_desc').value.trim();
  const btn = document.getElementById('sl_btn').value.trim();
  const action = document.getElementById('sl_action').value;
  if(!img) { showToast('Image URL जरूरी है', 'error'); return; }
  if(!title) { showToast('Slide का शीर्षक जरूरी है', 'error'); return; }
  sliderData.push({ img, tag: tag||'🇮🇳 RSP Bharat', title, desc, btn: btn||'🤝 सदस्य बनें', action });
  renderAdminSlider();
  ['sl_imgurl','sl_tag','sl_title','sl_desc','sl_btn'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('slideSaveMsg').textContent = '⚠️ Save button दबाएं ताकि live हो';
  document.getElementById('slideSaveMsg').style.color = 'var(--saffron)';
  showToast('Slide जोड़ी गई ✓', 'success');
};

window.saveSlides = async function() {
  const saveBtn = document.querySelector('[onclick="saveSlides()"]');
  if(saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '⏳ Saving...'; }
  try {
    // Delete all existing slider docs then re-add in order
    const existing = await getDocs(collection(db, 'siteSlider'));
    const delPromises = existing.docs.map(d => deleteDoc(doc(db, 'siteSlider', d.id)));
    await Promise.all(delPromises);
    // Save each slide with order index
    const addPromises = sliderData.map((sl, i) =>
      setDoc(doc(db, 'siteSlider', 'slide_' + i), { ...sl, order: i })
    );
    await Promise.all(addPromises);
    applySliderToHomepage();
    document.getElementById('slideSaveMsg').textContent = '✅ Saved! सभी devices पर live हो गया';
    document.getElementById('slideSaveMsg').style.color = 'var(--success)';
    document.getElementById('sliderPermissionAlert').style.display = 'none';
    showToast('Slider updated! सभी users को नई images दिखेंगी ✓', 'success');
  } catch(e) {
    const isPermission = e.message && e.message.toLowerCase().includes('permission');
    document.getElementById('slideSaveMsg').textContent = '❌ Save failed — ' + e.message;
    document.getElementById('slideSaveMsg').style.color = 'var(--danger)';
    if(isPermission) {
      document.getElementById('sliderPermissionAlert').style.display = 'block';
    }
    showToast('Save में समस्या: ' + e.message, 'error');
  } finally {
    if(saveBtn) { saveBtn.disabled = false; saveBtn.textContent = '💾 Changes Save करें'; }
  }
};

function applySliderToHomepage() {
  const track = document.getElementById('sliderTrack');
  const dotsEl = document.getElementById('slDots');
  if(!track) return;
  track.innerHTML = sliderData.map((sl, i) => `
    <div class="slide${i===0?' active':''}" role="group" aria-roledescription="slide" aria-label="${i+1} / ${sliderData.length}">
      <div class="slide-media">
        <img class="slide-blur" src="${esc(safeUrl(sl.img))}" alt="" aria-hidden="true" decoding="async">
        <img class="slide-img" src="${esc(safeUrl(sl.img))}" alt="${esc(sl.title||'RSP')}" decoding="async" ${i===0?'fetchpriority="high"':''} onerror="this.closest('.slide-media').classList.add('noimg')">
      </div>
      <div class="slide-overlay"><div class="slide-content">
        ${sl.tag ? `<div class="slide-tag">${esc(sl.tag)}</div>` : ''}
        <h2>${esc(sl.title)}</h2>
        <p>${esc(sl.desc||'')}</p>
        <div class="slide-actions">
          <button class="slide-btn" onclick="${sl.action==='register'?`openModal('registerModal')`:`showPage('${/^[a-z]+$/.test(sl.action||'')?sl.action:'home'}')`}">${esc(sl.btn)}</button>
        </div>
      </div></div>
    </div>
  `).join('');
  // Update dots
  dotsEl.innerHTML = sliderData.map((_,i) => `<button class="sl-dot${i===0?' active':''}" onclick="goSlide(${i})" aria-label="स्लाइड ${i+1}"></button>`).join('');
  document.querySelector('.sl-controls').style.display = sliderData.length > 1 ? '' : 'none';
  // Reset slider
  slideIdx = 0;
  clearInterval(slideTimer);
  window._slideTotal = sliderData.length;
  startSlider();
}

// Slides are loaded from Firestore via loadSliderFromFirestore() above.
// If Firestore has no data, the default HTML slides remain visible.

// ══════════════════════════════════════
// ── ID CARD GENERATOR ──
// ══════════════════════════════════════

let idCardCurrentMember = null;

function renderIdCardMemberList() {
  const q = (document.getElementById('idcard_search')?.value || '').toLowerCase();
  const filtered = allMembers.filter(m =>
    !q ||
    (m.fname+' '+m.lname).toLowerCase().includes(q) ||
    (m.id||'').toLowerCase().includes(q) ||
    (m.phone||'').includes(q)
  ).slice(0, 30);

  const el = document.getElementById('idcard_member_list');
  if (!el) return;
  if (!filtered.length) {
    el.innerHTML = '<p style="color:var(--gray);padding:1rem;">No members found.</p>';
    return;
  }
  el.innerHTML = filtered.map(m => `
    <div style="background:#fff;border:1px solid rgba(0,0,0,.07);border-radius:12px;padding:1rem;display:flex;align-items:center;gap:.75rem;cursor:pointer;transition:all .2s;"
      onmouseover="this.style.borderColor='var(--saffron)'"
      onmouseout="this.style.borderColor='rgba(0,0,0,.07)'"
      onclick="generateIdCard('${esc(m.id)}')">
      <div style="width:42px;height:42px;border-radius:50%;background:linear-gradient(135deg,var(--saffron),var(--gold));display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:1rem;flex-shrink:0;">${esc(m.fname[0])}</div>
      <div style="flex:1;min-width:0;">
        <div style="font-family:'Mukta',sans-serif;font-weight:700;font-size:.9rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(m.fname)} ${esc(m.lname)}</div>
        <div style="font-size:.75rem;color:var(--gray);font-family:monospace;">${esc(m.id)} · ${esc(m.state)}</div>
      </div>
      <span style="background:var(--saffron);color:#fff;font-size:.7rem;padding:.2rem .6rem;border-radius:6px;font-family:'Mukta',sans-serif;font-weight:700;white-space:nowrap;">Generate →</span>
    </div>`
  ).join('');
}

window.filterIdCardMembers = function() { renderIdCardMemberList(); };

// ═════════════════════════════════════════════════════════════
// ── ID CARD ENGINE (members + admin) ──
// Portrait CR80 card (54 × 85.6 mm) rendered at ~500 dpi: 1080 × 1712 px
// ═════════════════════════════════════════════════════════════
const CARD_W = 1080, CARD_H = 1712;
const C_INK = '#13213F', C_INK3 = '#0B1530', C_BHAGWA = '#E0600F', C_BHAGWA_D = '#B3470A',
      C_GOLD = '#C69A2D', C_MUTED = '#5E6678', C_LINE = '#E5E1D8';
const SERIF = '"Tiro Devanagari Hindi", "Noto Serif Devanagari", serif';
const SANS  = '"Mukta", "Noto Sans Devanagari", sans-serif';
const SITE_LABEL = 'www.rspbharat.org';
// '/assets/logo.png' is served from your own domain by Netlify (see _redirects), so the canvas can export it.
const LOGO_SRCS = ['/assets/logo.png'];
const ROLE_LABEL = {
  member:    ['सक्रिय सदस्य', 'Active Member'],
  writer:    ['लेखक', 'Writer'],
  pracharak: ['प्रचारक', 'Pracharak'],
  leader:    ['पदाधिकारी', 'Office Bearer'],
  admin:     ['राष्ट्रीय पदाधिकारी', 'National Office Bearer']
};
let _cardLogo = null; // null = not tried, false = unavailable, Image = ok

function loadImg(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
}
async function cardAssets() {
  try {
    await Promise.all([
      document.fonts.load(`64px ${SERIF}`, 'राष्ट्रीय'),
      document.fonts.load(`800 40px ${SANS}`, 'सदस्य RSP'),
      document.fonts.load(`700 40px ${SANS}`, 'सदस्य RSP'),
      document.fonts.load(`500 40px ${SANS}`, 'सदस्य RSP')
    ]);
  } catch (e) {}
  if (_cardLogo === null) {
    _cardLogo = false;
    for (const src of LOGO_SRCS) {
      try {
        const img = await loadImg(src);
        const t = document.createElement('canvas'); t.width = t.height = 2;
        const tx = t.getContext('2d'); tx.drawImage(img, 0, 0, 2, 2); tx.getImageData(0, 0, 1, 1); // throws if tainted
        _cardLogo = img; break;
      } catch (e) {}
    }
  }
}

function rr(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function fitText(ctx, text, maxW, size, weightFamily) {
  let s = size;
  do { ctx.font = weightFamily.replace('{s}', s); if (ctx.measureText(text).width <= maxW) break; s -= 2; } while (s > 18);
  return s;
}
function wrapLines(ctx, text, maxW) {
  const words = String(text).split(' '); const lines = []; let line = '';
  for (const w of words) { const t = line ? line + ' ' + w : w; if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t; }
  if (line) lines.push(line); return lines;
}
function thread(ctx, y, h, x = 0, w = CARD_W) {
  const third = w / 3;
  ctx.fillStyle = '#FF9933'; ctx.fillRect(x, y, third, h);
  ctx.fillStyle = '#FFFFFF'; ctx.fillRect(x + third, y, third, h);
  ctx.fillStyle = '#138808'; ctx.fillRect(x + 2 * third, y, third + 1, h);
}
function wheel(ctx, cx, cy, r, alpha, color = '#FFFFFF') {
  ctx.save(); ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = Math.max(2, r / 60);
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, r * 0.16, 0, Math.PI * 2); ctx.stroke();
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * r * 0.16, cy + Math.sin(a) * r * 0.16);
    ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); ctx.stroke();
  }
  ctx.restore();
}
function drawLogo(ctx, cx, cy, r) {
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, r + 6, 0, Math.PI * 2); ctx.fillStyle = C_GOLD; ctx.fill();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fillStyle = '#FFFFFF'; ctx.fill();
  ctx.clip();
  if (_cardLogo) {
    const s = r * 2 * 0.98; ctx.drawImage(_cardLogo, cx - s / 2, cy - s / 2, s, s);
  } else {
    wheel(ctx, cx, cy, r * 0.8, 1, '#0B3D91');
  }
  ctx.restore();
}
function drawQR(ctx, text, x, y, size, dark = C_INK3) {
  if (!window.qrcode) return false;
  const qr = window.qrcode(0, 'M'); qr.addData(text); qr.make();
  const n = qr.getModuleCount(), cell = size / n;
  ctx.fillStyle = dark;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++)
    if (qr.isDark(r, c)) ctx.fillRect(Math.floor(x + c * cell), Math.floor(y + r * cell), Math.ceil(cell), Math.ceil(cell));
  return true;
}
function fmtDate(d) {
  const dt = d ? new Date(d) : new Date();
  return isNaN(dt) ? '—' : dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
async function verifyTokenFor(uid, memberId) {
  const seed = 'rsp-verify|' + (uid || memberId);
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
  return [...new Uint8Array(b)].slice(0, 12).map(x => x.toString(16).padStart(2, '0')).join('');
}
function verifyUrlFor(token) {
  const base = /^https?:/.test(location.protocol) ? location.origin : 'https://' + SITE_LABEL;
  return base + '/?verify=' + token;
}
async function publishVerify(m, token) {
  if (!m || !m.uid || !auth.currentUser) return;
  try {
    await setDoc(doc(db, 'verify', token), {
      id: m.id, fname: m.fname || '', lname: m.lname || '', state: m.state || '',
      role: m.role || 'member', joinDate: m.joinDate || '', uid: m.uid
    });
  } catch (e) { /* not migrated yet or not permitted — card still works */ }
}

// ── FRONT ──
async function drawCardFront(canvas, m, photo, token) {
  await cardAssets();
  canvas.width = CARD_W; canvas.height = CARD_H;
  const ctx = canvas.getContext('2d'); const W = CARD_W, H = CARD_H;
  ctx.clearRect(0, 0, W, H);
  ctx.save(); rr(ctx, 0, 0, W, H, 56); ctx.clip();
  ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, W, H);

  // header
  const HB = 560;
  const g = ctx.createLinearGradient(0, 0, 0, HB); g.addColorStop(0, C_INK3); g.addColorStop(1, C_INK);
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, HB);
  wheel(ctx, W - 90, 110, 300, 0.07);
  wheel(ctx, 60, HB - 40, 180, 0.05);
  drawLogo(ctx, W / 2, 140, 84);
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#FFFFFF'; fitText(ctx, 'राष्ट्रीय सवर्ण परिषद्', W - 120, 74, `{s}px ${SERIF}`);
  ctx.fillText('राष्ट्रीय सवर्ण परिषद्', W / 2, 302);
  ctx.fillStyle = '#E9C873'; ctx.font = `700 26px ${SANS}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '7px';
  ctx.fillText('RASHTRIYA SAVARN PARISHAD', W / 2, 346);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  // card type pill
  ctx.font = `700 30px ${SANS}`;
  const pill = 'सदस्य पहचान पत्र  |  MEMBER ID CARD';
  const pw = ctx.measureText(pill).width + 64;
  ctx.fillStyle = C_BHAGWA; rr(ctx, (W - pw) / 2, 374, pw, 58, 29); ctx.fill();
  ctx.fillStyle = '#FFFFFF'; ctx.fillText(pill, W / 2, 414);
  thread(ctx, HB, 12);

  // photo
  const PW = 336, PH = 404, PX = (W - PW) / 2, PY = 466;
  ctx.save(); ctx.shadowColor = 'rgba(11,21,48,.28)'; ctx.shadowBlur = 30; ctx.shadowOffsetY = 10;
  ctx.fillStyle = '#FFFFFF'; rr(ctx, PX - 14, PY - 14, PW + 28, PH + 28, 30); ctx.fill(); ctx.restore();
  ctx.save(); rr(ctx, PX, PY, PW, PH, 20); ctx.clip();
  if (photo) {
    const s = Math.max(PW / photo.width, PH / photo.height);
    const dw = photo.width * s, dh = photo.height * s;
    ctx.drawImage(photo, PX + (PW - dw) / 2, PY + (PH - dh) / 2, dw, dh);
  } else {
    const pg = ctx.createLinearGradient(0, PY, 0, PY + PH); pg.addColorStop(0, '#EEF0F5'); pg.addColorStop(1, '#DCE1EC');
    ctx.fillStyle = pg; ctx.fillRect(PX, PY, PW, PH);
    ctx.fillStyle = '#9AA3B8'; ctx.font = `160px ${SERIF}`;
    ctx.fillText((m.fname || '?').charAt(0), W / 2, PY + PH / 2 + 50);
    ctx.font = `600 26px ${SANS}`; ctx.fillText('फ़ोटो लगाएं', W / 2, PY + PH - 36);
  }
  ctx.restore();
  ctx.strokeStyle = C_BHAGWA; ctx.lineWidth = 5; rr(ctx, PX - 14, PY - 14, PW + 28, PH + 28, 30); ctx.stroke();

  // name + role
  const name = `${m.fname || ''} ${m.lname || ''}`.trim();
  ctx.fillStyle = C_INK; fitText(ctx, name, W - 120, 70, `{s}px ${SERIF}`);
  ctx.fillText(name, W / 2, 958);
  const [rh, re] = ROLE_LABEL[m.role] || ROLE_LABEL.member;
  ctx.font = `700 32px ${SANS}`;
  const rt = `${rh}  ·  ${re}`; const rw = ctx.measureText(rt).width + 56;
  ctx.fillStyle = '#FDF0E6'; rr(ctx, (W - rw) / 2, 984, rw, 58, 29); ctx.fill();
  ctx.fillStyle = C_BHAGWA_D; ctx.fillText(rt, W / 2, 1024);

  // details: ID | mobile, address (full width), member since | issued
  const GX = 80, GW = W - 160, CW = GW / 2;
  let gy = 1070;
  ctx.strokeStyle = C_LINE; ctx.lineWidth = 2;
  const hline = y => { ctx.beginPath(); ctx.moveTo(GX, y); ctx.lineTo(W - GX, y); ctx.stroke(); };
  const cell = (x, y, label, value, w, accent) => {
    ctx.textAlign = 'left';
    ctx.fillStyle = C_MUTED; ctx.font = `500 24px ${SANS}`; ctx.fillText(label, x, y + 40);
    ctx.fillStyle = accent ? C_BHAGWA_D : C_INK; fitText(ctx, value, w - 20, 40, `800 {s}px ${SANS}`);
    ctx.fillText(value, x, y + 88);
  };
  hline(gy);
  cell(GX, gy, 'सदस्य संख्या / Member ID', m.id || '—', CW, true);
  cell(GX + CW + 36, gy, 'मोबाइल / Mobile', m.phone ? '+91 ' + String(m.phone).replace(/^\+?91/, '').replace(/(\d{5})(\d{5})/, '$1 $2') : '—', CW - 36);
  ctx.beginPath(); ctx.moveTo(GX + CW + 4, gy + 18); ctx.lineTo(GX + CW + 4, gy + 100); ctx.stroke();
  gy += 112; hline(gy);
  // address: up to two lines
  const addr = (m.address && m.address.trim()) || [m.city, m.state].filter(Boolean).join(', ') || '—';
  ctx.textAlign = 'left'; ctx.fillStyle = C_MUTED; ctx.font = `500 24px ${SANS}`; ctx.fillText('पता / Address', GX, gy + 40);
  ctx.fillStyle = C_INK; ctx.font = `700 32px ${SANS}`;
  let lines = wrapLines(ctx, addr, GW);
  if (lines.length > 2) { lines = lines.slice(0, 2); while (ctx.measureText(lines[1] + '…').width > GW && lines[1].length) lines[1] = lines[1].slice(0, -1); lines[1] += '…'; }
  lines.forEach((l, i) => ctx.fillText(l, GX, gy + 84 + i * 42));
  gy += lines.length > 1 ? 150 : 112; hline(gy);
  cell(GX, gy, 'सदस्यता तिथि / Member since', fmtDate(m.joinDate), CW);
  cell(GX + CW + 36, gy, 'जारी / Issued', fmtDate(), CW - 36);
  ctx.beginPath(); ctx.moveTo(GX + CW + 4, gy + 18); ctx.lineTo(GX + CW + 4, gy + 100); ctx.stroke();
  gy += 112; hline(gy);

  // footer: QR + verification note + seal
  const FY = gy + 22;
  const qs = 132;
  ctx.fillStyle = '#FFFFFF'; ctx.fillRect(GX - 6, FY - 6, qs + 12, qs + 12);
  const hasQR = token && drawQR(ctx, verifyUrlFor(token), GX, FY, qs);
  ctx.textAlign = 'left';
  ctx.fillStyle = C_INK; ctx.font = `700 28px ${SANS}`;
  ctx.fillText(hasQR ? 'स्कैन कर सत्यापित करें' : 'सत्यापन: ' + SITE_LABEL, GX + qs + 28, FY + 56);
  ctx.fillStyle = C_MUTED; ctx.font = `500 24px ${SANS}`;
  ctx.fillText('Scan to verify membership', GX + qs + 28, FY + 94);
  // seal
  const sx = W - GX - 66, sy = FY + qs / 2;
  ctx.save(); ctx.strokeStyle = C_GOLD; ctx.lineWidth = 4;
  ctx.beginPath(); ctx.arc(sx, sy, 62, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(sx, sy, 51, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = C_GOLD; ctx.textAlign = 'center'; ctx.font = `800 30px ${SANS}`; ctx.fillText('RSP', sx, sy + 4);
  ctx.font = `600 20px ${SANS}`; ctx.fillText('2017', sx, sy + 28);
  ctx.restore();

  // bottom strip
  ctx.fillStyle = C_INK3; ctx.fillRect(0, H - 70, W, 70);
  thread(ctx, H - 76, 6);
  ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(255,255,255,.88)'; ctx.font = `600 25px ${SANS}`;
  ctx.fillText(`${SITE_LABEL}   |   +91 91938 55021`, W / 2, H - 26);
  ctx.restore();
}

// ── BACK ──
async function drawCardBack(canvas, m, token) {
  await cardAssets();
  canvas.width = CARD_W; canvas.height = CARD_H;
  const ctx = canvas.getContext('2d'); const W = CARD_W, H = CARD_H;
  ctx.clearRect(0, 0, W, H);
  ctx.save(); rr(ctx, 0, 0, W, H, 56); ctx.clip();
  const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, C_INK); g.addColorStop(1, C_INK3);
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  wheel(ctx, W / 2, 700, 520, 0.05);

  drawLogo(ctx, W / 2, 128, 60);
  ctx.textAlign = 'center'; ctx.fillStyle = '#FFFFFF';
  fitText(ctx, 'राष्ट्रीय सवर्ण परिषद्', W - 140, 54, `{s}px ${SERIF}`);
  ctx.fillText('राष्ट्रीय सवर्ण परिषद्', W / 2, 254);
  thread(ctx, 292, 8, W / 2 - 180, 360);

  // QR panel
  const QP = 500, QX = (W - QP) / 2, QY = 350;
  ctx.fillStyle = '#FFFFFF'; rr(ctx, QX, QY, QP, QP, 28); ctx.fill();
  const ok = token && drawQR(ctx, verifyUrlFor(token), QX + 40, QY + 40, QP - 80);
  if (!ok) { ctx.fillStyle = C_MUTED; ctx.font = `600 28px ${SANS}`; ctx.fillText('QR उपलब्ध नहीं', W / 2, QY + QP / 2); }
  ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.font = `500 28px ${SANS}`;
  ctx.fillText('सदस्यता की पुष्टि के लिए QR कोड स्कैन करें', W / 2, QY + QP + 62);
  ctx.fillStyle = '#FFB27A'; ctx.font = `800 46px ${SANS}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '4px';
  ctx.fillText(m.id || '', W / 2, QY + QP + 124);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

  // instructions
  let y = 1078;
  ctx.textAlign = 'left'; ctx.fillStyle = '#E9C873'; ctx.font = `34px ${SERIF}`;
  ctx.fillText('निर्देश', 90, y); y += 22;
  const rules = [
    'यह कार्ड राष्ट्रीय सवर्ण परिषद् की संपत्ति है और हस्तांतरणीय नहीं है।',
    'सदस्यता की पुष्टि केवल QR कोड या ' + SITE_LABEL + ' से करें।',
    'संगठन से अलग होने पर यह कार्ड स्वतः अमान्य हो जाएगा।',
    'यह कार्ड मिलने पर कृपया नीचे दिए नंबर पर सूचित करें।'
  ];
  ctx.font = `500 27px ${SANS}`;
  rules.forEach((t) => {
    const lines = wrapLines(ctx, t, W - 220);
    y += 46;
    ctx.fillStyle = '#FF9933'; ctx.beginPath(); ctx.arc(102, y - 9, 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.84)';
    lines.forEach((l, i) => { ctx.fillText(l, 128, y + i * 38); });
    y += (lines.length - 1) * 38;
  });

  // holder's signature
  const sgY = H - 300;
  ctx.strokeStyle = 'rgba(255,255,255,.45)'; ctx.lineWidth = 2; ctx.setLineDash([10, 8]);
  ctx.beginPath(); ctx.moveTo(W - 470, sgY); ctx.lineTo(W - 90, sgY); ctx.stroke(); ctx.setLineDash([]);
  ctx.textAlign = 'right'; ctx.fillStyle = 'rgba(255,255,255,.6)'; ctx.font = `500 24px ${SANS}`;
  ctx.fillText('सदस्य के हस्ताक्षर / Holder\'s signature', W - 90, sgY + 38);
  ctx.textAlign = 'left'; ctx.fillStyle = 'rgba(255,255,255,.6)';
  ctx.fillText('रक्त समूह / Blood group: ______', 90, sgY + 38);
  // contact
  ctx.strokeStyle = 'rgba(255,255,255,.15)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(90, H - 206); ctx.lineTo(W - 90, H - 206); ctx.stroke();
  ctx.textAlign = 'center'; ctx.fillStyle = '#FFFFFF'; ctx.font = `700 28px ${SANS}`;
  ctx.fillText('पंजीकृत कार्यालय: हाथरस, उत्तर प्रदेश — 204101', W / 2, H - 140);
  ctx.fillStyle = 'rgba(255,255,255,.7)'; ctx.font = `500 25px ${SANS}`;
  ctx.fillText('+91 91938 55021   |   rashtriyasawarnparishad@gmail.com', W / 2, H - 94);
  thread(ctx, H - 40, 40);
  ctx.restore();
}

// ── export helpers ──
function cardFileName(m, part) { return (`RSP-ID-${m.id || 'card'}-${part}`).replace(/[^\w\-]+/g, '_') + '.png'; }
function saveCanvas(canvas, name) {
  canvas.toBlob(b => {
    if (!b) { showToast('डाउनलोड नहीं हो सका, फिर से कोशिश करें', 'error'); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }, 'image/png');
}
function combineCards(front, back) {
  const pad = 70, gap = 70, c = document.createElement('canvas');
  c.width = CARD_W * 2 + gap + pad * 2; c.height = CARD_H + pad * 2;
  const x = c.getContext('2d'); x.fillStyle = '#F2F0EB'; x.fillRect(0, 0, c.width, c.height);
  x.drawImage(front, pad, pad); x.drawImage(back, pad + CARD_W + gap, pad);
  return c;
}
function printCards(front, back, title) {
  const f = front.toDataURL('image/png'), b = back.toDataURL('image/png');
  const w = window.open('', '_blank');
  if (!w) { showToast('पॉप-अप ब्लॉक है — कृपया अनुमति दें', 'error'); return; }
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
  <style>@page{size:A4;margin:15mm}body{margin:0;font-family:sans-serif;color:#555}
  .row{display:flex;gap:10mm;justify-content:center;margin-top:10mm}
  .c{display:flex;flex-direction:column;align-items:center;gap:3mm;font-size:9pt}
  img{width:54mm;height:85.6mm;border-radius:3.2mm;outline:0.2mm dashed #bbb;outline-offset:1mm}
  p{text-align:center;font-size:9pt;margin-top:8mm}</style></head>
  <body><div class="row"><div class="c"><img src="${f}">आगे / Front</div><div class="c"><img src="${b}" onload="setTimeout(()=>print(),300)">पीछे / Back</div></div>
  <p>असली आकार (54 × 85.6 mm) में प्रिंट करें: प्रिंट सेटिंग में "Scale 100%" / "Actual size" चुनें। PDF के लिए "Save as PDF" चुनें।</p></body></html>`);
  w.document.close();
}
async function photoFromFile(file) {
  if (!file || !/^image\//.test(file.type)) throw new Error('not-image');
  if (file.size > 15 * 1024 * 1024) throw new Error('too-big');
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImg(url);
    // centre-crop to 5:6 portrait and shrink, so it can be stored on this device
    const tw = 600, th = 720, c = document.createElement('canvas'); c.width = tw; c.height = th;
    const s = Math.max(tw / img.width, th / img.height);
    c.getContext('2d').drawImage(img, (tw - img.width * s) / 2, (th - img.height * s) / 2, img.width * s, img.height * s);
    return c.toDataURL('image/jpeg', 0.88);
  } finally { URL.revokeObjectURL(url); }
}

// ── MEMBER: my card ──
const photoKey = id => 'rsp_card_photo_' + id;
const addrKey = id => 'rsp_card_address_' + id;
function getMyAddress(id) { try { return localStorage.getItem(addrKey(id)) || ''; } catch (e) { return ''; } }
window.memberAddressChanged = function (el) {
  const u = currentUser; if (!u) return;
  const v = el.value.replace(/\s+/g, ' ').slice(0, 140);
  try { localStorage.setItem(addrKey(u.id), v); } catch (e) {}
  clearTimeout(window._addrT); window._addrT = setTimeout(renderMyCard, 350);
};
function getMyPhoto(id) { try { return localStorage.getItem(photoKey(id)); } catch (e) { return null; } }
async function renderMyCard() {
  const u = currentUser; if (!u) return;
  const f = document.getElementById('myCardFront'), b = document.getElementById('myCardBack');
  if (!f || !b) return;
  const token = await verifyTokenFor(u.uid || auth.currentUser?.uid, u.id);
  const src = getMyPhoto(u.id); let photo = null;
  if (src) { try { photo = await loadImg(src); } catch (e) {} }
  const thumb = document.getElementById('myPhotoThumb'), av = document.getElementById('dashAvatar');
  if (src) {
    if (thumb) thumb.innerHTML = `<img src="${esc(src)}" alt="">`;
    if (av) av.innerHTML = `<img src="${esc(src)}" alt="">`;
  } else if (av) av.textContent = (u.fname || 'स').charAt(0);
  const addrEl = document.getElementById('myAddressInput');
  const addr = getMyAddress(u.id);
  if (addrEl && document.activeElement !== addrEl) addrEl.value = addr;
  await drawCardFront(f, { ...u, uid: u.uid || auth.currentUser?.uid, address: addr }, photo, token);
  await drawCardBack(b, u, token);
  publishVerify({ ...u, uid: u.uid || auth.currentUser?.uid }, token);
}
window.downloadMyData = function () {
  const u = currentUser; if (!u) return;
  const keep = ['id','fname','lname','phone','email','state','city','role','referredBy','joinDate','status','consentAt','consentVersion'];
  const data = { organisation: 'राष्ट्रीय सवर्ण परिषद् (rspbharat.org)', exportedAt: new Date().toISOString(), member: {} };
  keep.forEach(k => { if (u[k] !== undefined) data.member[k] = u[k]; });
  data.note = 'पहचान पत्र की फ़ोटो केवल आपके डिवाइस पर रहती है और हमारे सर्वर पर संग्रहीत नहीं है।';
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'RSP-my-data-' + u.id + '.json';
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
};
window.requestAccountDeletion = function () {
  const u = currentUser; if (!u) return;
  if (!confirm('क्या आप सच में अपना खाता और सदस्यता हटवाना चाहते हैं? अनुरोध स्वीकार होने के बाद आपका पहचान पत्र अमान्य हो जाएगा।')) return;
  const body = `नमस्ते,\n\nकृपया मेरा सदस्य खाता और उससे जुड़ी जानकारी हटा दें।\n\nसदस्य संख्या: ${u.id}\nनाम: ${u.fname} ${u.lname}\nपंजीकृत ईमेल: ${u.email}\nपंजीकृत मोबाइल: ${u.phone}\n\nधन्यवाद`;
  location.href = 'mailto:rashtriyasawarnparishad@gmail.com?subject=' + encodeURIComponent('खाता हटाने का अनुरोध — ' + u.id) + '&body=' + encodeURIComponent(body);
};

window.memberPhotoChosen = async function (input) {
  const u = currentUser; if (!u || !input.files[0]) return;
  try {
    const data = await photoFromFile(input.files[0]);
    try { localStorage.setItem(photoKey(u.id), data); } catch (e) {}
    showToast('फ़ोटो लग गई ✓', 'success');
    await renderMyCard();
  } catch (e) { showToast(e.message === 'too-big' ? 'फ़ोटो 15 MB से छोटी होनी चाहिए' : 'कृपया JPG या PNG फ़ोटो चुनें', 'error'); }
  input.value = '';
};
window.myCardDownload = async function (part) {
  const u = currentUser; if (!u) return;
  const f = document.getElementById('myCardFront'), b = document.getElementById('myCardBack');
  if (!getMyPhoto(u.id) && !confirm('कार्ड पर अभी फ़ोटो नहीं है। क्या बिना फ़ोटो डाउनलोड करें?')) return;
  if (part === 'front') saveCanvas(f, cardFileName(u, 'front'));
  else if (part === 'back') saveCanvas(b, cardFileName(u, 'back'));
  else saveCanvas(combineCards(f, b), cardFileName(u, 'card'));
  showToast('पहचान पत्र डाउनलोड हो रहा है ✓', 'success');
};
window.myCardPrint = function () {
  const u = currentUser; if (!u) return;
  printCards(document.getElementById('myCardFront'), document.getElementById('myCardBack'), 'RSP ID — ' + u.id);
};

// ── ADMIN: card for any member ──
let _overridePhotoDataURL = null;
window.generateIdCard = async function (memberId) {
  const m = allMembers.find(x => x.id === memberId); if (!m) return;
  idCardCurrentMember = m; _overridePhotoDataURL = null;
  const panel = document.getElementById('idcard_preview_panel');
  panel.style.display = 'block';
  document.getElementById('idcard_preview_name').textContent = 'पहचान पत्र — ' + m.fname + ' ' + m.lname + ' (' + m.id + ')';
  const t = document.getElementById('adminPhotoThumb'); if (t) t.textContent = 'फ़ोटो';
  const ai = document.getElementById('adminAddressInput'); if (ai) ai.value = '';
  await drawAdminCard();
  panel.scrollIntoView({ behavior: 'smooth' });
};
async function drawAdminCard() {
  const m = idCardCurrentMember; if (!m) return;
  const token = await verifyTokenFor(m.uid, m.id);
  let photo = null;
  if (_overridePhotoDataURL) { try { photo = await loadImg(_overridePhotoDataURL); } catch (e) {} }
  const ad = (document.getElementById('adminAddressInput') || {}).value || '';
  await drawCardFront(document.getElementById('idCardCanvas'), { ...m, address: ad }, photo, token);
  await drawCardBack(document.getElementById('idCardBackCanvas'), m, token);
  publishVerify(m, token);
}
window.adminAddressChanged = function () { clearTimeout(window._aaT); window._aaT = setTimeout(drawAdminCard, 350); };
window.applyPhotoFile = async function (input) {
  if (!input.files[0]) return;
  try {
    _overridePhotoDataURL = await photoFromFile(input.files[0]);
    const t = document.getElementById('adminPhotoThumb'); if (t) t.innerHTML = `<img src="${esc(_overridePhotoDataURL)}" alt="">`;
    await drawAdminCard();
  } catch (e) { showToast('कृपया JPG या PNG फ़ोटो चुनें', 'error'); }
  input.value = '';
};
window.downloadIdCard = function (part) {
  const m = idCardCurrentMember; if (!m) return;
  const f = document.getElementById('idCardCanvas'), b = document.getElementById('idCardBackCanvas');
  if (part === 'front') saveCanvas(f, cardFileName(m, 'front'));
  else if (part === 'back') saveCanvas(b, cardFileName(m, 'back'));
  else saveCanvas(combineCards(f, b), cardFileName(m, 'card'));
};
window.printIdCard = function () {
  const m = idCardCurrentMember; if (!m) return;
  printCards(document.getElementById('idCardCanvas'), document.getElementById('idCardBackCanvas'), 'RSP ID — ' + m.id);
};

// ── PUBLIC: verify a card (?verify=TOKEN) ──
window.openVerify = function (token) {
  const box = document.getElementById('verifyResult');
  const input = document.getElementById('verifyInput');
  if (input) input.value = token || '';
  box.innerHTML = '';
  openModal('verifyModal');
  if (token) runVerify(token);
};
window.verifyFromInput = function () {
  let v = (document.getElementById('verifyInput').value || '').trim();
  const m = v.match(/verify=([a-f0-9]{24})/i); if (m) v = m[1];
  runVerify(v.toLowerCase());
};
async function runVerify(token) {
  const box = document.getElementById('verifyResult');
  if (!/^[a-f0-9]{24}$/.test(token)) {
    box.innerHTML = `<p style="color:var(--danger);margin-top:1rem">कार्ड का QR कोड स्कैन करें या उसका पूरा लिंक यहाँ डालें।</p>`; return;
  }
  box.innerHTML = '<p style="color:var(--muted);margin-top:1rem">जाँच हो रही है…</p>';
  try {
    const d = await getDoc(doc(db, 'verify', token));
    if (!d.exists()) throw new Error('nf');
    const v = d.data(); const [rh] = ROLE_LABEL[v.role] || ROLE_LABEL.member;
    box.innerHTML = `<div class="verify-box"><div class="verify-seal ok">✓</div>
      <h3 style="font-size:1.5rem">सत्यापित सदस्य</h3>
      <p style="color:var(--muted)">यह कार्ड राष्ट्रीय सवर्ण परिषद् द्वारा जारी है।</p>
      <div class="verify-rows">
        <div><span>नाम</span><b>${esc(v.fname)} ${esc(v.lname)}</b></div>
        <div><span>सदस्य संख्या</span><b>${esc(v.id)}</b></div>
        <div><span>पद</span><b>${esc(rh)}</b></div>
        <div><span>राज्य</span><b>${esc(v.state)}</b></div>
        <div><span>सदस्यता तिथि</span><b>${esc(fmtDate(v.joinDate))}</b></div>
      </div></div>`;
  } catch (e) {
    box.innerHTML = `<div class="verify-box"><div class="verify-seal bad">!</div>
      <h3 style="font-size:1.4rem">सत्यापन नहीं हो सका</h3>
      <p style="color:var(--muted)">यह कार्ड हमारे रिकॉर्ड में नहीं मिला। संदेह होने पर +91 91938 55021 पर संपर्क करें।</p></div>`;
  }
}
(function checkVerifyParam() {
  const t = new URLSearchParams(location.search).get('verify');
  if (t) setTimeout(() => window.openVerify(t.toLowerCase().replace(/[^a-f0-9]/g, '').slice(0, 24)), 300);
})();

// ── WRITER ──
async function renderWriterPanel() {
  const u = currentWriter || currentUser;
  if (!u) { window.showPage('home'); return; }
  document.getElementById('writerName').textContent = u.fname + ' ' + u.lname + ' (' + u.id + ')';
  await loadPosts();
  const mine = allPosts.filter(p => p.authorId === u.id && !p._id.startsWith('sp'));
  const el = document.getElementById('writerPostsList');
  el.innerHTML = mine.length === 0
    ? '<p style="color:var(--gray);text-align:center;padding:1rem;">No posts yet. Write your first post below!</p>'
    : `<div class="table-wrap"><table><thead><tr><th>Title</th><th>Category</th><th>Date</th><th>Actions</th></tr></thead><tbody>
      ${mine.map(p => {
        const date = p.createdAt instanceof Date ? p.createdAt : (p.createdAt?.toDate ? p.createdAt.toDate() : new Date(p.createdAt||Date.now()));
        return `<tr><td>${esc(p.title)}</td><td>${esc(p.category)}</td><td>${date.toLocaleDateString('en-IN')}</td><td><div class="action-btns"><button class="btn btn-sm" style="background:var(--light-gray);color:var(--navy);" onclick="editPost('${p._id}')">Edit</button><button class="btn btn-sm btn-danger" onclick="writerDeletePost('${p._id}')">Delete</button></div></td></tr>`;
      }).join('')}
      </tbody></table></div>`;
}

window.publishPost = async function() {
  const u = currentWriter || currentUser;
  if (!u || !auth.currentUser) { showToast('Please login as writer', 'error'); return; }
  const title   = document.getElementById('postTitle').value.trim();
  const cat     = document.getElementById('postCat').value;
  const img     = document.getElementById('postImg').value.trim();
  const excerpt = document.getElementById('postExcerpt').value.trim();
  const body    = document.getElementById('postBody').value.trim();
  const editId  = document.getElementById('editPostId').value;
  if (!title||!excerpt||!body) { showToast('Fill title, excerpt and body', 'error'); return; }

  // Convert simple markdown to HTML
  const bodyHtml = esc(body)
    .replace(/### (.+)/g, '<h3 style="font-family:Mukta,sans-serif;font-size:1.3rem;font-weight:800;color:#0A1628;margin:1.5rem 0 .75rem;">$1</h3>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/^- (.+)/gm, '<li style="margin-bottom:.4rem;">$1</li>')
    .split('\n\n').map(b => b.startsWith('<') ? b : `<p>${b}</p>`).join('');

  showToast('Publishing...');

  // Get current Firebase Auth user uid — required for Firestore rules
  const fireUser = auth.currentUser;
  const data = {
    title, category:cat, img, excerpt, body:bodyHtml,
    author: u.fname + ' ' + u.lname,
    authorId: u.id,
    authorUid: fireUser ? fireUser.uid : '',
    role: u.role,
    createdAt: new Date().toISOString()
  };

  try {
    if (editId && !editId.startsWith('sp')) {
      await updateDoc(doc(db, 'posts', editId), data);
      showToast('Post updated! ✓', 'success');
    } else {
      await addDoc(collection(db, 'posts'), data);
      showToast('Post published! 🎉', 'success');
    }
    clearPostForm();
    await loadPosts();
    await renderWriterPanel();
  } catch(e) {
    // Give a helpful specific message for permission errors
    if (e.code === 'permission-denied' || e.message.includes('permission')) {
      showToast('⚠️ Firestore rules need updating! See instructions below.', 'error');
      // Show the rules fix banner
      document.getElementById('rulesFixBanner').style.display = 'block';
      document.getElementById('rulesFixBanner').scrollIntoView({ behavior:'smooth' });
    } else {
      showToast('Error: ' + e.message, 'error');
    }
  }
};

window.editPost = function(id) {
  const p = allPosts.find(x => x._id === id); if (!p) return;
  document.getElementById('editPostId').value   = id;
  document.getElementById('postTitle').value    = p.title;
  document.getElementById('postCat').value      = p.category;
  document.getElementById('postImg').value      = p.img || '';
  document.getElementById('postExcerpt').value  = p.excerpt;
  document.getElementById('postBody').value     = p.body; // stored as html but editable
  document.getElementById('postFormTitle').textContent = '✏️ Edit Post';
  document.getElementById('postBody').scrollIntoView({ behavior:'smooth' });
};

window.clearPostForm = function() {
  ['editPostId','postTitle','postImg','postExcerpt','postBody'].forEach(id => document.getElementById(id).value='');
  document.getElementById('postFormTitle').textContent = '➕ Write New Post';
};

window.writerDeletePost = async function(id) {
  if (!confirm('Delete this post?')) return;
  try {
    await deleteDoc(doc(db,'posts',id));
    showToast('Post deleted');
    await loadPosts();
    await renderWriterPanel();
  } catch(e) {
    if (e.code === 'permission-denied' || e.message.includes('permission')) {
      showToast('⚠️ Firestore rules need updating! See the yellow banner below.', 'error');
      document.getElementById('rulesFixBanner').style.display = 'block';
    } else { showToast('Error: '+e.message,'error'); }
  }
};

window.copyRules = function() {
  const text = document.getElementById('rulesCode').textContent;
  navigator.clipboard.writeText(text).then(() => showToast('Rules copied! Now paste in Firebase Console → Firestore → Rules → Publish', 'success'));
};

window.insertFmt = function(before, after) {
  const ta = document.getElementById('postBody');
  const s = ta.selectionStart, e = ta.selectionEnd;
  const sel = ta.value.substring(s, e);
  ta.value = ta.value.substring(0,s) + before + sel + after + ta.value.substring(e);
  ta.focus(); ta.selectionStart = s + before.length; ta.selectionEnd = e + before.length;
};

// ── HERO STATS ──
async function updateHeroStats() {
  try {
    const c = await getDoc(doc(db,'meta','memberCounter'));
    const t = c.exists() ? Math.max(0, (c.data().count || 1000) - 1000) : 0;
    const display = t < 100000 ? '1,00,000+' : t.toLocaleString('en-IN') + '+';
    (document.getElementById('heroTotalMembers')||{}).textContent = display;
  } catch(e) {
    (document.getElementById('heroTotalMembers')||{}).textContent = '1,00,000+';
  }
}

// ── REFERRAL URL DETECTION ──
function extractRef() {
  const s = new URLSearchParams(window.location.search);
  if (s.get('ref')) return s.get('ref').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20);
  const h = window.location.hash;
  if (h && h.includes('ref=')) {
    const hp = new URLSearchParams(h.replace(/^#\/?/, ''));
    if (hp.get('ref')) return hp.get('ref').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20);
  }
  const m = window.location.href.match(/[?&#]ref=([A-Za-z0-9-]+)/);
  if (m) return m[1].toUpperCase();
  return null;
}

async function checkRefLink() {
  const ref = extractRef(); if (!ref) return;
  const ri  = document.getElementById('reg_ref');
  const rb  = document.getElementById('refBanner');
  const rbn = document.getElementById('refBannerName');
  ri.value = ref; ri.readOnly = true;
  ri.style.background = '#f0fdf4'; ri.style.borderColor = 'var(--green)';
  ri.style.color = 'var(--green)'; ri.style.fontWeight = '700';
  rb.classList.remove('hidden'); rbn.textContent = ref + ' (verifying...)';
  openModal('registerModal');
  try {
    // Targeted query — only fetch the referring member
    rbn.textContent = (await lookupLogin(ref)) ? ref + ' ✓' : ref + ' (not found)';
  } catch(e) { rbn.textContent = ref; }
}

// ── INIT ──
updateNav();
if (PAGE === 'home') { updateHeroStats(); renderHomeNews(); checkPollParam(); }
if (PAGE === 'news') renderAllNews();
checkRefLink();
document.querySelectorAll('.nb-nav a[data-page]').forEach(a => a.classList.toggle('active', a.dataset.page === PAGE));

// ════════════════════════════════════════
// ──── POLL SYSTEM ────────────────────
// ════════════════════════════════════════

// ── Admin: manage poll option list ──
window.addPollOpt = function() {
  const inp = document.getElementById('pollOptInput');
  const val = inp.value.trim();
  if (!val) return;
  if (pollOptions.includes(val)) { showToast('This option already exists','error'); return; }
  pollOptions.push(val);
  inp.value = '';
  renderPollOptList();
  inp.focus();
};

function renderPollOptList() {
  const el = document.getElementById('pollOptList');
  if (!el) return;
  el.innerHTML = pollOptions.map((o,i) =>
    `<div class="poll-opt-item">
      <span style="background:var(--saffron);color:#fff;border-radius:50%;width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;font-size:.75rem;font-weight:700;flex-shrink:0;">${i+1}</span>
      <span style="flex:1;">${esc(o)}</span>
      <button onclick="removePollOpt(${i})" title="Remove">✕</button>
    </div>`
  ).join('');
}

window.removePollOpt = function(i) {
  pollOptions.splice(i,1);
  renderPollOptList();
};

window.clearPollForm = function() {
  document.getElementById('pollQuestion').value = '';
  document.getElementById('pollOptInput').value = '';
  pollOptions = [];
  renderPollOptList();
  ['pf_name','pf_phone','pf_email','pf_state','pf_district'].forEach(id => {
    const el = document.getElementById(id); if(el) el.checked = true;
  });
  document.getElementById('pollStatusSelect').value = 'active';
};

// ── Admin: create poll ──
window.createPoll = async function() {
  const q = document.getElementById('pollQuestion').value.trim();
  if (!q) { showToast('Please enter poll question','error'); return; }
  if (pollOptions.length < 2) { showToast('Add at least 2 options','error'); return; }
  const fields = {
    name:     document.getElementById('pf_name').checked,
    phone:    document.getElementById('pf_phone').checked,
    email:    document.getElementById('pf_email').checked,
    state:    document.getElementById('pf_state').checked,
    district: document.getElementById('pf_district').checked
  };
  const status = document.getElementById('pollStatusSelect').value;
  try {
    const ref = await addDoc(collection(db,'polls'), {
      question: q,
      options:  pollOptions,
      fields,
      status,
      createdAt: serverTimestamp(),
      createdBy: currentUser?.id || 'admin'
    });
    showToast('✅ Poll created successfully!','success');
    clearPollForm();
    await loadAdminPolls();
    // Show share link
    const link = buildPollLink(ref.id);
    showToast(`Poll link ready! Share: ${link}`,'success');
  } catch(e) {
    showToast('Error creating poll: '+e.message,'error');
  }
};

function buildPollLink(pollId) {
  return `${window.location.origin}/?poll=${pollId}`;
}

// ── Admin: load all polls ──
async function loadAdminPolls() {
  try {
    const snap = await getDocs(query(collection(db,'polls'), orderBy('createdAt','desc')));
    allPolls = snap.docs.map(d => ({...d.data(), _id: d.id}));
  } catch(e) { allPolls = []; }
  renderAdminPollList();
}

function renderAdminPollList() {
  const el = document.getElementById('adminPollList');
  const badge = document.getElementById('pollCountBadge');
  if (badge) badge.textContent = allPolls.length;
  if (!el) return;
  if (!allPolls.length) { el.innerHTML = '<p style="color:var(--gray);text-align:center;padding:2rem;">No polls yet. Create one above!</p>'; return; }
  el.innerHTML = allPolls.map(p => {
    const link = buildPollLink(p._id);
    const waMsg = encodeURIComponent(`🗳️ *जनमत सर्वेक्षण | RSP Bharat*\n\n${p.question}\n\nअपना मत दें 👇\n${link}`);
    const waLink = `https://wa.me/?text=${waMsg}`.replace(/'/g,'%27');
    const optTags = (p.options||[]).map(o=>`<span class="poll-opt-tag">${esc(o)}</span>`).join('');
    return `
    <div class="poll-card">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:1rem;flex-wrap:wrap;">
        <div style="flex:1;">
          <span class="poll-status ${p.status==='active'?'active':'closed'}">${p.status==='active'?'🟢 Active':'🔴 Closed'}</span>
          <div class="poll-card-title">${esc(p.question)}</div>
          <div class="poll-options-preview">${optTags}</div>
          <div class="poll-meta">${p.createdAt?.toDate ? p.createdAt.toDate().toLocaleDateString('en-IN') : 'Just now'} &nbsp;·&nbsp; 🗳️ Votes: <strong id="vcount_${p._id}">...</strong></div>
        </div>
        <div style="display:flex;flex-direction:column;gap:.5rem;flex-shrink:0;">
          <button class="btn btn-primary btn-sm" onclick="viewPollResults('${p._id}')">📊 Results</button>
          <button class="btn btn-sm" style="background:#25d366;color:#fff;" onclick="window.open('${waLink}','_blank')">📱 WhatsApp</button>
          <button class="btn btn-sm btn-navy" onclick="togglePollStatus('${p._id}','${p.status}')">${p.status==='active'?'🔴 Close':'🟢 Reopen'}</button>
          <button class="btn btn-sm btn-danger" onclick="deletePoll('${p._id}')">🗑️ Delete</button>
        </div>
      </div>
      <div class="poll-share-box">
        <span>${link}</span>
        <button class="copy-btn" onclick="copyText('${link}',this)">Copy Link</button>
        <a href="${waLink}" target="_blank" style="background:#25d366;color:#fff;padding:.4rem .9rem;border-radius:7px;font-size:.78rem;font-weight:700;text-decoration:none;white-space:nowrap;">📱 Share</a>
      </div>
    </div>`;
  }).join('');
  // Load vote counts async
  allPolls.forEach(p => loadVoteCount(p._id));
}

async function loadVoteCount(pollId) {
  try {
    const snap = await getCountFromServer(collection(db,'polls',pollId,'votes'));
    const el = document.getElementById(`vcount_${pollId}`);
    if (el) el.textContent = snap.data().count;
  } catch(e) {}
}

window.copyText = function(text, btn) {
  navigator.clipboard.writeText(text).then(() => {
    if (btn) { btn.textContent = 'Copied!'; btn.classList.add('copied'); setTimeout(()=>{btn.textContent='Copy Link';btn.classList.remove('copied');},2000); }
  });
};

window.togglePollStatus = async function(pollId, current) {
  const newStatus = current === 'active' ? 'closed' : 'active';
  try {
    await updateDoc(doc(db,'polls',pollId), {status: newStatus});
    showToast(`Poll ${newStatus === 'active' ? 'reopened' : 'closed'}`, 'success');
    await loadAdminPolls();
  } catch(e) { showToast('Error: '+e.message,'error'); }
};

window.deletePoll = async function(pollId) {
  if (!confirm('Delete this poll and all its votes? This cannot be undone.')) return;
  try {
    // Delete all votes first
    const votesSnap = await getDocs(collection(db,'polls',pollId,'votes'));
    const dels = votesSnap.docs.map(d => deleteDoc(d.ref));
    await Promise.all(dels);
    await deleteDoc(doc(db,'polls',pollId));
    showToast('Poll deleted','success');
    await loadAdminPolls();
    document.getElementById('pollResultsPanel').style.display='none';
  } catch(e) { showToast('Error: '+e.message,'error'); }
};

// ── Admin: view poll results ──
window.viewPollResults = async function(pollId) {
  const panel = document.getElementById('pollResultsPanel');
  const content = document.getElementById('pollResultsContent');
  const titleEl = document.getElementById('pollResultsTitle');
  panel.style.display = 'block';
  content.innerHTML = '<p style="color:var(--gray);text-align:center;padding:2rem;">Loading results...</p>';
  panel.scrollIntoView({behavior:'smooth'});
  try {
    const poll = allPolls.find(p => p._id === pollId);
    if (!poll) { content.innerHTML = '<p>Poll not found</p>'; return; }
    titleEl.textContent = `📊 Results: ${poll.question}`;
    const snap = await getDocs(collection(db,'polls',pollId,'votes'));
    const votes = snap.docs.map(d => d.data());
    const total = votes.length;
    if (!total) { content.innerHTML = '<div style="text-align:center;padding:2rem;color:var(--gray);">No votes yet for this poll.</div>'; return; }
    // Count per option
    const counts = {};
    (poll.options||[]).forEach(o => counts[o] = 0);
    votes.forEach(v => { if (counts[v.option] !== undefined) counts[v.option]++; });
    // Build result bars
    const barsHtml = (poll.options||[]).map(opt => {
      const c = counts[opt]||0;
      const pct = total ? Math.round(c/total*100) : 0;
      return `<div style="margin-bottom:1rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:.3rem;">
          <span style="font-family:'Mukta',sans-serif;font-weight:600;font-size:.9rem;">${esc(opt)}</span>
          <span style="font-family:'Mukta',sans-serif;font-weight:800;color:var(--saffron);">${c} votes (${pct}%)</span>
        </div>
        <div class="poll-result-bar"><div class="poll-result-bar-fill" style="width:${pct}%"></div></div>
      </div>`;
    }).join('');
    // Build voter table
    const showFields = poll.fields || {};
    const headerCols = ['Option',
      showFields.name!==false?'Name':'',
      showFields.phone!==false?'Phone':'',
      showFields.email!==false?'Email':'',
      showFields.state!==false?'State':'',
      showFields.district!==false?'District':'',
      'Time'
    ].filter(Boolean);
    const rowsHtml = votes.map(v => {
      const t = v.submittedAt?.toDate ? v.submittedAt.toDate().toLocaleString('en-IN') : '-';
      const cols = [`<td><span class="badge badge-active" style="font-family:'Mukta',sans-serif;">${esc(v.option||'-')}</span></td>`,
        showFields.name!==false?`<td>${esc(v.name||'-')}</td>`:'',
        showFields.phone!==false?`<td>${esc(v.phone||'-')}</td>`:'',
        showFields.email!==false?`<td>${esc(v.email||'-')}</td>`:'',
        showFields.state!==false?`<td>${esc(v.state||'-')}</td>`:'',
        showFields.district!==false?`<td>${esc(v.district||'-')}</td>`:'',
        `<td style="font-size:.75rem;color:var(--gray);">${t}</td>`
      ].filter(Boolean);
      return `<tr>${cols.join('')}</tr>`;
    }).join('');
    const link = buildPollLink(pollId);
    const waMsg = encodeURIComponent(`🗳️ *जनमत सर्वेक्षण | RSP Bharat*\n\n${poll.question}\n\nअपना मत दें 👇\n${link}`);
    content.innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:1rem;margin-bottom:1.5rem;">
        <div class="admin-stat"><div class="admin-stat-val">${total}</div><div class="admin-stat-label">Total Votes</div></div>
        <div class="admin-stat" style="border-color:var(--green);"><div class="admin-stat-val">${(poll.options||[]).length}</div><div class="admin-stat-label">Options</div></div>
        <div class="admin-stat" style="border-color:var(--gold);"><div class="admin-stat-val" style="font-size:1.1rem;">${poll.status==='active'?'🟢 Active':'🔴 Closed'}</div><div class="admin-stat-label">Status</div></div>
      </div>
      <h4 style="font-family:'Mukta',sans-serif;margin-bottom:1rem;">📊 Vote Distribution</h4>
      ${barsHtml}
      <div style="display:flex;gap:.75rem;flex-wrap:wrap;margin-bottom:1.5rem;">
        <a href="https://wa.me/?text=${waMsg}" target="_blank" style="display:inline-flex;align-items:center;gap:.4rem;background:#25d366;color:#fff;padding:.6rem 1.2rem;border-radius:8px;font-weight:700;font-size:.85rem;text-decoration:none;">📱 Share on WhatsApp</a>
        <button class="btn btn-sm btn-navy" onclick="exportPollCSV('${pollId}')">📥 Export CSV</button>
      </div>
      <h4 style="font-family:'Mukta',sans-serif;margin-bottom:1rem;">👥 Voter Details</h4>
      <div class="table-wrap"><table>
        <thead><tr>${headerCols.map(h=>`<th>${h}</th>`).join('')}</tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table></div>`;
  } catch(e) { content.innerHTML = `<p style="color:var(--danger);">Error loading results: ${esc(e.code||'error')}</p>`; }
};

window.exportPollCSV = async function(pollId) {
  const poll = allPolls.find(p => p._id === pollId);
  if (!poll) return;
  const snap = await getDocs(collection(db,'polls',pollId,'votes'));
  const votes = snap.docs.map(d => d.data());
  const fields = poll.fields || {};
  const headers = ['Option',
    fields.name!==false?'Name':'',
    fields.phone!==false?'Phone':'',
    fields.email!==false?'Email':'',
    fields.state!==false?'State':'',
    fields.district!==false?'District':'',
    'Time'
  ].filter(Boolean);
  const rows = votes.map(v => {
    const t = v.submittedAt?.toDate ? v.submittedAt.toDate().toLocaleString('en-IN') : '';
    return [v.option||'',
      fields.name!==false?v.name||'':'',
      fields.phone!==false?v.phone||'':'',
      fields.email!==false?v.email||'':'',
      fields.state!==false?v.state||'':'',
      fields.district!==false?v.district||'':'',
      t
    ].filter((_,i)=>headers[i]).join(',');
  });
  const csv = [headers.join(','), ...rows].join('\n');
  const a = document.createElement('a');
  a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
  a.download = `poll_${pollId}_votes.csv`;
  a.click();
};

// ════════════════════════════════════════
// ── PUBLIC POLL PAGE ──
// ════════════════════════════════════════

async function checkPollParam() {
  const params = new URLSearchParams(window.location.search);
  const pollId = params.get('poll');
  if (!pollId) return;
  currentPollId = pollId;
  // Hide main site, show poll page
  document.getElementById('publicPollPage').style.display = 'block';
  document.body.style.overflow = 'hidden';
  await loadPublicPoll(pollId);
}

async function loadPublicPoll(pollId) {
  try {
    const snap = await getDocs(query(collection(db,'polls'), where('__name__','==',pollId)));
    // Alternative: fetch by doc ID
    const dref = doc(db,'polls',pollId);
    const dsnap = await getDocs(collection(db,'polls'));
    const found = dsnap.docs.find(d => d.id === pollId);
    if (!found) { document.getElementById('publicPollQuestion').textContent = 'Poll not found or has been removed.'; return; }
    const poll = {...found.data(), _id: found.id};
    renderPublicPoll(poll);
  } catch(e) {
    document.getElementById('publicPollQuestion').textContent = 'Unable to load poll. Please try again.';
  }
}

function renderPublicPoll(poll) {
  document.getElementById('publicPollQuestion').textContent = poll.question;
  const votesRef = collection(db,'polls',poll._id,'votes');
  getCountFromServer(votesRef).then(s => {
    document.getElementById('publicPollMeta').textContent =
      `कुल ${s.data().count} लोगों ने मत दिया · ${poll.status==='active'?'✅ मतदान खुला है':'🔴 मतदान बंद हो गया'}`;
  }).catch(()=>{});
  // Render options
  const optDiv = document.getElementById('publicPollOptions');
  optDiv.innerHTML = (poll.options||[]).map(opt =>
    `<button class="poll-option-btn" data-opt="${esc(opt)}" onclick="selectPollOption(this,this.dataset.opt)">
      <span class="opt-radio"></span>${esc(opt)}
    </button>`
  ).join('');
  // If poll closed, disable submit
  if (poll.status !== 'active') {
    document.querySelector('#pollStep1 .btn-primary').disabled = true;
    document.querySelector('#pollStep1 .btn-primary').style.opacity = '.5';
    document.querySelector('#pollStep1 .btn-primary').textContent = '🔴 मतदान बंद हो गया';
  }
  // Render dynamic fields in step 2
  const fields = poll.fields || {};
  const fieldsHtml = [
    fields.name!==false ? `<div class="form-group"><label style="font-family:'Mukta',sans-serif;font-size:.85rem;font-weight:600;color:var(--navy);display:block;margin-bottom:.35rem;">पूरा नाम (Full Name) *</label><input type="text" id="pv_name" placeholder="अपना पूरा नाम लिखें" style="width:100%;padding:.75rem 1rem;border:2px solid #e8eaed;border-radius:10px;font-size:.9rem;font-family:'Mukta',sans-serif;outline:none;"></div>` : '',
    fields.phone!==false ? `<div class="form-group" style="margin-top:.75rem;"><label style="font-family:'Mukta',sans-serif;font-size:.85rem;font-weight:600;color:var(--navy);display:block;margin-bottom:.35rem;">मोबाइल नंबर *</label><input type="tel" id="pv_phone" placeholder="10 अंकों का मोबाइल नंबर" maxlength="10" style="width:100%;padding:.75rem 1rem;border:2px solid #e8eaed;border-radius:10px;font-size:.9rem;font-family:'Mukta',sans-serif;outline:none;"></div>` : '',
    fields.email!==false ? `<div class="form-group" style="margin-top:.75rem;"><label style="font-family:'Mukta',sans-serif;font-size:.85rem;font-weight:600;color:var(--navy);display:block;margin-bottom:.35rem;">ईमेल (Email)</label><input type="email" id="pv_email" placeholder="your@email.com" style="width:100%;padding:.75rem 1rem;border:2px solid #e8eaed;border-radius:10px;font-size:.9rem;font-family:'Mukta',sans-serif;outline:none;"></div>` : '',
    fields.state!==false ? `<div class="form-group" style="margin-top:.75rem;"><label style="font-family:'Mukta',sans-serif;font-size:.85rem;font-weight:600;color:var(--navy);display:block;margin-bottom:.35rem;">राज्य (State) *</label><input type="text" id="pv_state" placeholder="जैसे: Uttar Pradesh" style="width:100%;padding:.75rem 1rem;border:2px solid #e8eaed;border-radius:10px;font-size:.9rem;font-family:'Mukta',sans-serif;outline:none;"></div>` : '',
    fields.district!==false ? `<div class="form-group" style="margin-top:.75rem;"><label style="font-family:'Mukta',sans-serif;font-size:.85rem;font-weight:600;color:var(--navy);display:block;margin-bottom:.35rem;">जिला (District) *</label><input type="text" id="pv_district" placeholder="जैसे: Lucknow" style="width:100%;padding:.75rem 1rem;border:2px solid #e8eaed;border-radius:10px;font-size:.9rem;font-family:'Mukta',sans-serif;outline:none;"></div>` : ''
  ].filter(Boolean).join('');
  document.getElementById('pollDynamicFields').innerHTML = fieldsHtml;
  // WhatsApp share after vote
  const link = buildPollLink(poll._id);
  const waMsg = encodeURIComponent(`🗳️ *जनमत सर्वेक्षण | RSP Bharat*\n\n${poll.question}\n\nआप भी अपना मत दें 👇\n${link}`);
  document.getElementById('pollWAShareBtn').href = `https://wa.me/?text=${waMsg}`;
}

window.selectPollOption = function(btn, opt) {
  document.querySelectorAll('.poll-option-btn').forEach(b => b.classList.remove('selected'));
  btn.classList.add('selected');
  selectedPollOption = opt;
};

window.pollNext = function() {
  if (!selectedPollOption) { showToast('कृपया एक विकल्प चुनें','error'); return; }
  document.getElementById('pollSelectedLabel').textContent = selectedPollOption;
  document.getElementById('pollStep1').style.display = 'none';
  document.getElementById('pollStep2').style.display = 'block';
};

window.pollBack = function() {
  document.getElementById('pollStep2').style.display = 'none';
  document.getElementById('pollStep1').style.display = 'block';
};

window.submitVote = async function() {
  if (!currentPollId || !selectedPollOption) return;
  // Collect field values
  const voteData = {
    option:      selectedPollOption,
    pollId:      currentPollId,
    submittedAt: serverTimestamp()
  };
  const gv = id => { const el = document.getElementById(id); return el ? el.value.trim() : null; };
  if (gv('pv_name')     !== null) voteData.name     = gv('pv_name');
  if (gv('pv_phone')    !== null) voteData.phone    = gv('pv_phone');
  if (gv('pv_email')    !== null) voteData.email    = gv('pv_email');
  if (gv('pv_state')    !== null) voteData.state    = gv('pv_state');
  if (gv('pv_district') !== null) voteData.district = gv('pv_district');
  // Basic validation
  if (voteData.name !== undefined && !voteData.name) { showToast('कृपया नाम भरें','error'); return; }
  if (voteData.phone !== undefined && !voteData.phone) { showToast('कृपया मोबाइल नंबर भरें','error'); return; }
  if (voteData.state !== undefined && !voteData.state) { showToast('कृपया राज्य भरें','error'); return; }
  if (voteData.district !== undefined && !voteData.district) { showToast('कृपया जिला भरें','error'); return; }
  try {
    if (voteData.phone) {
      const ph = voteData.phone.replace(/[^0-9+]/g,'');
      if (ph.length < 10) { showToast('कृपया सही मोबाइल नंबर भरें','error'); return; }
      voteData.phone = ph;
      await setDoc(doc(db,'polls',currentPollId,'votes', ph), voteData);
    } else {
      await addDoc(collection(db,'polls',currentPollId,'votes'), voteData);
    }
    document.getElementById('pollStep2').style.display = 'none';
    document.getElementById('pollStep3').style.display = 'block';
  } catch(e) {
    showToast(e.code === 'permission-denied' ? 'इस नंबर से पहले ही मत दिया जा चुका है या मतदान बंद है' : 'मत दर्ज करने में समस्या, फिर से कोशिश करें','error');
  }
};
