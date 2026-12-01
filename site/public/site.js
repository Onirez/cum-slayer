document.addEventListener('DOMContentLoaded', () => {
  const nav = document.querySelector('.top nav');
  if (!nav) return;
  const active = nav.querySelector('[aria-current="page"]');
  const update = () => nav.classList.toggle('can-scroll-right', nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1);
  if (active && nav.scrollWidth > nav.clientWidth) active.scrollIntoView({ block: 'nearest', inline: 'center' });
  nav.addEventListener('scroll', update, { passive: true });
  window.addEventListener('resize', update);
  document.fonts.ready.then(update);
  update();
});
