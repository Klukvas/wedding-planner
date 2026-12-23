// Long names: shrink the display size until the longest word fits, so names never break mid-word.
function fitNames() {
  for (const h of document.querySelectorAll('h1[data-fit]')) {
    h.style.fontSize = '';
    const cs = getComputedStyle(h);
    const room = h.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const words = [...h.children].flatMap((line) => line.textContent.split(/\s+|(?<=-)/)).filter(Boolean);
    const widest = Math.max(...words.map((word) => ctx.measureText(word).width));
    if (widest > room) h.style.fontSize = `${Math.floor((parseFloat(cs.fontSize) * room) / widest * 0.94)}px`;
  }
}
// Load the display faces before measuring, otherwise the fallback font is measured.
Promise.all([...document.querySelectorAll('h1[data-fit]')].map((h) => {
  const cs = getComputedStyle(h);
  return document.fonts.load(`${cs.fontStyle} ${cs.fontWeight} 40px ${cs.fontFamily}`, h.textContent);
})).then(fitNames);
addEventListener('resize', fitNames);
