(function () {
  try {
    var t = localStorage.getItem('tw-qvm-theme');
    var theme = t === 'light' ? 'light' : 'dark';
    var el = document.documentElement;
    el.dataset.theme = theme;
    if (theme === 'light') {
      el.classList.remove('dark');
    } else {
      el.classList.add('dark');
    }
  } catch (e) {}
})();
