try {
  document.documentElement.classList.toggle('light', localStorage.getItem('holdem_theme_v1') === 'light');
} catch { /* use the default dark theme */ }
