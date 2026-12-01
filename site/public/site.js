'use strict';

const hero = document.querySelector('.hero, .gate');
const canMove = window.matchMedia('(pointer: fine) and (prefers-reduced-motion: no-preference)');
if (hero) {
  const reset = () => {
    hero.style.removeProperty('--art-x');
    hero.style.removeProperty('--art-y');
  };
  hero.addEventListener('pointermove', (event) => {
    if (!canMove.matches || event.pointerType !== 'mouse') return;
    const bounds = hero.getBoundingClientRect();
    hero.style.setProperty('--art-x', `${(event.clientX - bounds.left) / bounds.width * 14 - 7}px`);
    hero.style.setProperty('--art-y', `${(event.clientY - bounds.top) / bounds.height * 10 - 5}px`);
  }, { passive: true });
  hero.addEventListener('pointerleave', reset);
  canMove.addEventListener('change', reset);
}

if (navigator.clipboard?.writeText) {
  const status = document.getElementById('copie-statut');
  for (const button of document.querySelectorAll('button[data-copy]')) {
    let timer;
    button.hidden = false;
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy);
        status.textContent = `${button.dataset.copy} copié`;
        button.textContent = 'Copié';
      } catch {
        status.textContent = 'Copie impossible';
        button.textContent = 'Copie impossible';
      }
      clearTimeout(timer);
      timer = setTimeout(() => { button.textContent = 'Copier'; }, 1800);
    });
  }
}
