(() => {
  'use strict';

  // The cells and their palette sample assets/app-icon.png.
  const logo = [
    '',
    '',
    '                                                         323',
    '            21233                  323                3311113',
    '           211111123              2111             33211111113',
    '          3111111111123         3111113         33211111111111',
    '          111111111111113     321111113  3222122111111111111112',
    '         311111111111111113332111111113311111111111111111111111',
    '         2111111111111111111111111111111111111111111111111111113',
    '         1111111111111111111111111111111111111111111111111111112',
    '         1111111111111111111111111111111111111111111111111111112',
    '         1111311111111111111111111111111111111111111111111211112',
    '         1111 41111111111111111111111111111111111111111113311112',
    '         111134 211111111111111111111111111111111111111134211113',
    '         21112443111111111111111111111111111111111111112  11111',
    '         311113111111112211111111111111111111221111111111211112',
    '          11111111123333333321111111111112333333332111111111113',
    '          2111111133321111123321111111123321111123331111111112',
    '           111112332111111111231111111132111111111233211111113',
    '        33211111333111111111113311111133111111111113331111111123',
    '       321111112332111111111113311111133211111111112332111111123',
    '         322111233311111111113 31111113 311111111113332111113',
    '           31111 4 311111112 4 11111111 4 211111113 4 11111113',
    '          3111112 44433333 4431111111111344 33333444 211111112',
    '         31111111133 4444443211111111111123444444 331111111112',
    '         211111111111112111111111111111111111121111111112333',
    '         332222211111111111111111111111111111111111111112',
    '               2111111111111111111111111111111111111111113',
    '              3111111111111111111222211111111111111111123',
    '                32211111112555555555555555551111111233',
    '                    33333155555555555555555552333',
    '                         55555555522255555552',
    '                         25555556666666555552',
    '                         35555526666666255553',
    '                          2111166666666611113',
    '                         211111166666661111113',
    '                        21111111126221111111113',
    '                       2111111111111111111111113',
    '                      211111111111111111111111113',
    '                     21111111111111111111111111113',
    '                    211111111111111111111111111111',
    '                   31111111111111111111111111111112',
    '                  3111111111111111111111111111111112',
  ];
  const glyphs = ['', '+', '*', '#', '@', '%', '&'];
  const iconPalette = ['#7181aa', '#000000', '#505056', '#abacb5', '#ffffff', '#4037b1', '#d5b471'];
  const scramble = 'RUNE<>/[]{}+*#%=~.:01';
  const scribble = 'runevmxzkqp';
  const braille = Array.from('⠿⡿⢿⣟⣯⣷⣻⣽⣾⣿');
  const loadTime = 5000;
  // The bundled soundtrack fades during its final second.
  const workspaceRevealTime = 6000;
  const openingTime = 7500;
  const columns = 70;
  const particleSize = 10;
  const particleSpacing = 7;
  const spriteSize = 12;

  function logoCells() {
    return logo.flatMap((line, row) => Array.from({ length: columns }, (_, column) => {
      const ink = Number(line[column]) || 0;
      if (!ink && Math.random() > .15) return null;
      const resolveAt = (column / columns * .42 + row / logo.length * .18 + Math.random() * .4) * 4750;
      return { ink, column, row, resolveAt };
    }).filter(Boolean));
  }

  function drawLogo(context, size, cells, elapsed) {
    const width = size / columns;
    const height = size / logo.length;
    context.clearRect(0, 0, size, size);
    context.font = `${width * 1.52}px "DejaVu Sans Mono", monospace`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    for (const { ink, column, row, resolveAt } of cells) {
      const settled = elapsed >= resolveAt;
      if (settled && !ink) continue;
      const symbol = settled ? glyphs[ink] : scramble[Math.floor(Math.random() * scramble.length)];
      const baseOpacity = settled ? 1 : ink ? .35 + Math.random() * .37 : .19;
      context.fillStyle = iconPalette[ink];
      context.globalAlpha = baseOpacity * Math.min(1, (logo.length - row) / 5);
      context.fillText(symbol, (column + .5) * width, (row + .5) * height);
    }
    context.globalAlpha = 1;
  }

  function drawWelcome(welcome, elapsed) {
    for (const [index, part] of welcome.entries()) {
      const label = part.textContent;
      const settled = Math.max(0, Math.floor((elapsed - 250 - index * 420) * label.length / 3800));
      if (settled >= label.length) {
        delete part.dataset.scribble;
        continue;
      }
      const tail = label.slice(settled).replace(/[a-z]/gi, letter => {
        const randomLetter = scribble[Math.floor(Math.random() * scribble.length)];
        return letter === letter.toUpperCase() ? randomLetter.toUpperCase() : randomLetter;
      });
      part.dataset.scribble = label.slice(0, settled) + tail;
    }
  }

  function sampleBranding(logoCanvas, welcome) {
    const logoBounds = logoCanvas.getBoundingClientRect();
    const labels = Array.from(welcome, part => ({ part, bounds: part.getBoundingClientRect() }));
    const boxes = [logoBounds, ...labels.map(label => label.bounds)];
    const left = Math.floor(Math.min(...boxes.map(box => box.left)));
    const top = Math.floor(Math.min(...boxes.map(box => box.top)));
    const right = Math.ceil(Math.max(...boxes.map(box => box.right)));
    const bottom = Math.ceil(Math.max(...boxes.map(box => box.bottom)));
    const mask = document.createElement('canvas');
    mask.width = Math.max(1, Math.ceil((right - left) / particleSpacing));
    mask.height = Math.max(1, Math.ceil((bottom - top) / particleSpacing));
    const context = mask.getContext('2d', { willReadFrequently: true });
    context.scale(1 / particleSpacing, 1 / particleSpacing);
    context.translate(-left, -top);
    context.drawImage(logoCanvas, logoBounds.left, logoBounds.top, logoBounds.width, logoBounds.height);
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    for (const { part, bounds } of labels) {
      const style = getComputedStyle(part);
      context.font = `${style.fontSize} ${style.fontFamily}`;
      context.fillText(part.textContent, bounds.left + bounds.width / 2, bounds.top + bounds.height / 2, bounds.width);
    }

    const pixels = context.getImageData(0, 0, mask.width, mask.height).data;
    const particles = [];
    for (let y = 0; y < mask.height; y++) {
      for (let x = 0; x < mask.width; x++) {
        const alpha = pixels[(y * mask.width + x) * 4 + 3] / 255;
        if (alpha < .17) continue;
        particles.push({
          x: left + x * particleSpacing, y: top + y * particleSpacing,
          direction: Math.random() < .5 ? -1 : 1,
          approach: .74 + Math.random() * .18,
          spread: .1 + Math.random() * .08,
          lifetime: 1.3 + Math.random() * 1.05,
          delay: Math.random() * .15,
          opacity: .45 + alpha * .55,
          sprite: Math.floor(Math.random() * braille.length) * spriteSize
        });
      }
    }
    return particles;
  }

  function brailleAtlas(color) {
    const atlas = document.createElement('canvas');
    atlas.width = spriteSize * braille.length;
    atlas.height = spriteSize;
    const context = atlas.getContext('2d');
    context.font = `${spriteSize}px "DejaVu Sans", sans-serif`;
    context.fillStyle = color;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    braille.forEach((glyph, index) => context.fillText(glyph, (index + .5) * spriteSize, spriteSize / 2));
    return atlas;
  }

  function drawDust(context, atlas, particles, elapsed, width, height, offsetX, offsetY) {
    context.clearRect(0, 0, width, height);
    const centerX = width / 2;
    const horizon = height / 2;
    for (const particle of particles) {
      const age = Math.max(0, elapsed - particle.delay);
      if (age >= particle.lifetime) continue;
      const progress = age / particle.lifetime;
      // Perspective increases the distance along each ray as the particle approaches the viewer.
      const depth = progress * particle.approach;
      const travel = depth / (1 - depth);
      const originX = particle.x + offsetX;
      const originY = particle.y + offsetY;
      const verticalDistance = Math.max(Math.abs(originY - horizon), height * particle.spread);
      const x = originX + (originX - centerX) * travel;
      const y = originY + particle.direction * verticalDistance * travel;
      context.globalAlpha = particle.opacity * (1 - progress * progress);
      context.drawImage(atlas, particle.sprite, 0, spriteSize, spriteSize, x, y, particleSize, particleSize);
    }
    context.globalAlpha = 1;
  }

  window.startRuneOpening = onFinish => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const opening = document.querySelector('#rune-opening');
    if (!opening || Object.hasOwn(opening.dataset, 'active')) return false;
    const started = performance.now();
    const soundtrack = document.querySelector('#rune-opening-audio');
    let audioCancelled = false;
    function playBrowserAudio() {
      soundtrack?.play().catch(error => console.warn('Rune opening audio:', error.message));
    }
    if (window.glass?.playOpeningAudio) {
      window.glass.playOpeningAudio().catch(error => {
        if (audioCancelled) return;
        console.warn('Rune native opening audio:', error.message);
        playBrowserAudio();
      });
    } else {
      playBrowserAudio();
    }
    function stopAudio() {
      if (audioCancelled) return;
      audioCancelled = true;
      window.glass?.stopOpeningAudio?.().catch(error => console.warn('Rune opening audio:', error.message));
      soundtrack?.pause();
    }
    if (reducedMotion.matches) return false;
    const workspace = document.querySelector('#rune-workspace');
    const glass = document.querySelector('#rune-opening-glass');
    const intro = opening.querySelector('.rune-opening-intro');
    const canvas = intro.querySelector('canvas');
    const dust = opening.querySelector('.rune-opening-dust');
    const context = canvas.getContext('2d');
    const dustContext = dust.getContext('2d');
    if (!context || !dustContext) return false;

    const welcome = opening.querySelectorAll('#rune-welcome span');
    const cells = logoCells();
    let frame = 0;
    let lastDraw = -Infinity;
    let dustScene;
    let dustWidth = 0;
    let dustHeight = 0;
    function draw(elapsed) {
      drawLogo(context, canvas.width, cells, elapsed);
      drawWelcome(welcome, elapsed);
    }
    function resizeDust() {
      if (!dustScene) return;
      dustWidth = opening.clientWidth;
      dustHeight = opening.clientHeight;
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      dust.width = Math.ceil(dustWidth * scale);
      dust.height = Math.ceil(dustHeight * scale);
      dustContext.setTransform(scale, 0, 0, scale, 0, 0);
    }
    function revealWorkspace(elapsed) {
      const progress = (elapsed - workspaceRevealTime) / (openingTime - workspaceRevealTime);
      const across = Math.min(1, progress / .42);
      const up = Math.max(0, (progress - .42) / .58);
      const spread = across * (2 - across);
      const rise = up * up * (3 - 2 * up);
      workspace.style.setProperty('--rune-reveal-size', `${150 * spread + 65 * rise}% ${32 * spread + 178 * rise}%`);
      workspace.dataset.openingReveal = '';
      glass.style.opacity = 1 - rise;
    }
    function animate(now) {
      const elapsed = now - started;
      if (elapsed >= openingTime) {
        finish();
        return;
      }
      if (elapsed >= workspaceRevealTime) revealWorkspace(elapsed);
      if (elapsed >= loadTime) {
        if (!dustScene) {
          draw(loadTime);
          dustScene = {
            particles: sampleBranding(canvas, welcome),
            atlas: brailleAtlas(getComputedStyle(opening).color),
            width: opening.clientWidth,
            height: opening.clientHeight
          };
          intro.hidden = true;
          dust.hidden = false;
          resizeDust();
        }
        drawDust(dustContext, dustScene.atlas, dustScene.particles, (elapsed - loadTime) / 1000,
          dustWidth, dustHeight, (dustWidth - dustScene.width) / 2, (dustHeight - dustScene.height) / 2);
      } else if (now - lastDraw >= 75) {
        draw(elapsed);
        lastDraw = now;
      }
      frame = requestAnimationFrame(animate);
    }
    function motionChanged(event) { if (event.matches) finish(); }
    function skip(event) {
      if (event.key !== 'Escape') return;
      stopAudio();
      finish();
    }

    opening.dataset.active = '';
    draw(0);
    frame = requestAnimationFrame(animate);
    const deadline = setTimeout(finish, Math.max(0, openingTime - (performance.now() - started)));
    window.addEventListener('resize', resizeDust);
    reducedMotion.addEventListener('change', motionChanged);
    window.addEventListener('keydown', skip);

    function finish() {
      clearTimeout(deadline);
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resizeDust);
      reducedMotion.removeEventListener('change', motionChanged);
      window.removeEventListener('keydown', skip);
      delete workspace.dataset.openingReveal;
      workspace.style.removeProperty('--rune-reveal-size');
      glass.remove();
      opening.remove();
      onFinish();
    }
    return true;
  };
})();
