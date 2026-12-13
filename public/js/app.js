window.Gritzo = {
  showLoader(text = 'loading') {
    let el = document.getElementById('novaLoader');
    if (!el) {
      el = document.createElement('div');
      el.id = 'novaLoader';
      el.innerHTML = `<div class="nova-loader-box"><div class="nova-spinner"></div><span id="novaLoaderTxt"></span></div>`;
      document.body.appendChild(el);
    }
    const txtEl = document.getElementById('novaLoaderTxt');
    if (txtEl) {
      txtEl.textContent = text;
      txtEl.style.display = text ? 'block' : 'none';
    }
    el.classList.add('show');
  },

  hideLoader() {
    const el = document.getElementById('novaLoader');
    if (el) el.classList.remove('show');
  },

  navigate(url) {
    this.showLoader();
    window.location.href = url;
  },

  toast(msg, duration = 2200) {
    let el = document.getElementById('gToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'gToast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.remove('show'), duration);
  },

  async api(url, opts = {}) {
    if (url === '/api/me' && (!opts.method || opts.method.toUpperCase() === 'GET') && window.__USER_ME__) {
      const data = window.__USER_ME__;
      window.__USER_ME__ = null;
      return { status: 200, ok: true, ...data };
    }
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response' }));
    if (res.status === 401 && !url.includes('/auth/')) {
      window.location.href = '/h5/pages/reset/login';
      throw new Error('Unauthorized');
    }
    return { status: res.status, ...data };
  },

  formatINR(num) {
    const n = Number(num || 0);
    return '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  },

  openSupportSheet() {
    let sheet = document.getElementById('novaSupportSheet');
    if (!sheet) {
      const tgCh = window.__SUPPORT_LINKS__?.channel || 'https://t.me/+PFpsBOui5eg2ZTQ0';
      const tgSup = window.__SUPPORT_LINKS__?.support || 'https://t.me/gritzo000_milk';
      const hours = window.__SUPPORT_LINKS__?.hours || 'Monday to Friday, 10:00 AM to 6:00 PM';
      sheet = document.createElement('div');
      sheet.id = 'novaSupportSheet';
      sheet.innerHTML = `
        <div class="nss-panel">
          <div class="nss-head">
            <span class="nss-title">Customer Service</span>
            <button type="button" class="nss-close" onclick="Gritzo.closeSupportSheet()">&times;</button>
          </div>
          <a class="nss-item" href="${tgSup}" target="_blank">
            <div class="nss-left">
              <div class="nss-ico"><i class="fa-solid fa-headset"></i></div>
              <div>
                <div style="font-size:14px;font-weight:700;">Online Customer Service</div>
                <div style="font-size:11.5px;color:var(--muted);">Telegram Support</div>
              </div>
            </div>
            <i class="fa-solid fa-chevron-right" style="color:var(--muted);font-size:12px;"></i>
          </a>
          <a class="nss-item" href="${tgCh}" target="_blank">
            <div class="nss-left">
              <div class="nss-ico"><i class="fa-brands fa-telegram"></i></div>
              <div>
                <div style="font-size:14px;font-weight:700;">Official Telegram Channel</div>
                <div style="font-size:11.5px;color:var(--muted);">Latest news &amp; check-in codes</div>
              </div>
            </div>
            <i class="fa-solid fa-chevron-right" style="color:var(--muted);font-size:12px;"></i>
          </a>
          <div class="nss-hours">Working Hours: ${hours}</div>
        </div>`;
      sheet.addEventListener('click', (e) => {
        if (e.target === sheet) Gritzo.closeSupportSheet();
      });
      document.body.appendChild(sheet);
    }
    sheet.classList.add('open');
  },

  closeSupportSheet() {
    const sheet = document.getElementById('novaSupportSheet');
    if (sheet) sheet.classList.remove('open');
  },

  initSupportFab() {
    if (document.querySelector('.float-support-btn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'float-support-btn';
    btn.setAttribute('aria-label', 'Customer Service');
    btn.innerHTML = '<i class="iconfont icon-kehufuwukefu" style="font-size:24px;"></i>';
    btn.onclick = () => Gritzo.openSupportSheet();
    document.body.appendChild(btn);
  },

  renderBottomNav(activeKey) {
    const nav = document.getElementById('bottomNav');
    if (!nav) return;
    const items = [
      { key: 'home', label: 'Home', href: '/app/home', icon: 'iconfont icon-a-Property1Default' },
      { key: 'purchase', label: 'Products', href: '/app/purchase', icon: 'iconfont icon-a-Property1Variant4' },
      { key: 'tass', label: 'Work', href: '/app/tass', icon: 'iconfont icon-task-fill' },
      { key: 'team', label: 'Team', href: '/app/team', icon: 'iconfont icon-a-Property1Variant6' },
      { key: 'mine', label: 'Assets', href: '/app/mine', icon: 'iconfont icon-a-Property1Variant9' },
    ];
    nav.innerHTML = items
      .map(
        (it) => `
      <div class="nav-item ${it.key === activeKey ? 'active' : ''}" onclick="Gritzo.navigate('${it.href}')">
        <i class="nav-icon ${it.icon}" style="font-size:22px;"></i>
        <span>${it.label}</span>
      </div>`
      )
      .join('');
  },
};

document.addEventListener('DOMContentLoaded', () => {
  Gritzo.initSupportFab();
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a) return;
    const href = a.getAttribute('href') || '';
    if (
      href.startsWith('/') &&
      !href.startsWith('//') &&
      a.getAttribute('target') !== '_blank' &&
      !a.hasAttribute('download')
    ) {
      Gritzo.showLoader();
    }
  });
});

window.addEventListener('pageshow', () => {
  Gritzo.hideLoader();
});
