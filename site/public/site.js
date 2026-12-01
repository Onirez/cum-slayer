// Mobile nav: keep the active pill visible in the horizontally scrolling bar.
document.addEventListener('DOMContentLoaded', () => {
  const on = document.querySelector('.top nav a.on');
  if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest', inline: 'center' });
});
