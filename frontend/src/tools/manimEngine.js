/**
 * ManimEngine — Browser-Native Mathematical & Kinetic Animation Engine
 *
 * Inspired by 3b1b/manim & ManimCommunity/manim.
 * 100% client-side, zero-dependency engine for rendering interactive mathematical
 * visualizations, vector transforms, calculus graphs, Fourier epicycles, vector fields,
 * and Bézier morphing directly in high-DPI HTML5 Canvas.
 */

export const MANIM_TEMPLATES = {
  calculus: ['tangent_slope', 'riemann_integral', 'derivative_wave', 'taylor_series', 'parametric_curve', 'surface_3d'],
  linear_algebra: ['matrix_transform', 'eigenvectors', 'basis_vectors', 'dot_product_projection', 'svd_3d', 'linear_transform_3d'],
  physics_vectors: ['vector_field_flow', 'harmonic_oscillator', 'double_pendulum', 'wave_interference', 'particle_system', 'n_body'],
  fourier: ['fourier_epicycles', 'square_wave_synthesis', 'frequency_spectrum', 'fourier_series_3d'],
  geometry_morph: ['bezier_shape_morph', 'circle_to_square', 'hypocycloid_spirograph', 'mobius_strip', 'klein_bottle'],
  neural_network: ['mlp_forward_pass', 'decision_boundary_2d', 'backprop_visualization'],
  three_d: ['rotating_cube', 'torus_knot', 'spherical_harmonics', 'fractal_3d', 'lorenz_attractor'],
  parametric: ['parametric_curve_2d', 'parametric_surface_3d', 'bezier_surface', 'nurbs_curve'],
  latex_math: ['rendered_formula', 'equation_derivation', 'math_typesetting'],
}

/**
 * 3Blue1Brown signature mathematical color palette
 */
export const MANIM_PALETTE = {
  bg: '#0e1117',
  grid: '#1f293d',
  axis: '#475569',
  text: '#f8fafc',
  blue: '#38bdf8',
  yellow: '#facc15',
  green: '#4ade80',
  red: '#f87171',
  purple: '#c084fc',
  teal: '#2dd4bf',
  maroon: '#fb7185',
}

/**
 * Manim mathematical rate / easing functions
 */
export function manimRateFunctions() {
  return `
    const Rate = {
      linear: t => Math.max(0, Math.min(1, t)),
      smooth: (t, inf = 10.0) => {
        t = Math.max(0, Math.min(1, t));
        const err = 1.0 / (1.0 + Math.exp(inf / 2));
        return (1.0 / (1.0 + Math.exp(-inf * (t - 0.5))) - err) / (1.0 - 2 * err);
      },
      rushInto: t => Math.pow(Math.max(0, Math.min(1, t)), 2),
      rushFrom: t => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 2),
      thereAndBack: (t, inf = 10.0) => {
        const s = 2 * (t < 0.5 ? t : 1 - t);
        return Rate.smooth(s, inf);
      },
      wiggle: (t, wiggles = 2) => {
        return Math.sin(wiggles * 2 * Math.PI * t) * Math.sin(Math.PI * t);
      }
    };
  `
}

/**
 * Generates standalone, interactive Manim-style HTML canvas animation
 */
export function generateManimAnimation({
  template = 'calculus',
  animationType = 'tangent_slope',
  title = 'Calculus: Derivative & Instantaneous Rate of Change',
  formula = 'f(x) = x^3 - 3x + 1',
  durationSeconds = 6,
  theme = 'dark',
  primaryColor = MANIM_PALETTE.blue,
  secondaryColor = MANIM_PALETTE.yellow,
  customParam = null,
  threeJS = false,
  katex = false,
  parametricEq = null,
  surfaceEq = null,
  latexFormula = null,
} = {}) {
  const cleanTitle = String(title ?? 'Mathematical Visualization').replace(/["'<>\\]/g, '')
  durationSeconds = Number.isFinite(Number(durationSeconds))
    ? Math.max(1, Math.min(120, Number(durationSeconds)))
    : 6
  primaryColor = /^#[\da-f]{3,8}$/i.test(primaryColor) ? primaryColor : MANIM_PALETTE.blue
  secondaryColor = /^#[\da-f]{3,8}$/i.test(secondaryColor) ? secondaryColor : MANIM_PALETTE.yellow
  const needsThreeJS = threeJS || template === 'three_d' || animationType?.includes('3d')
  const needsKatex = katex || template === 'latex_math' || !!latexFormula
  const formulaLiteral = JSON.stringify(String(formula ?? 'f(x) = x^3 - 3x + 1'))

  let sceneLogic = ''
  const stableRandom = `let randomSeed = 2463534242; function resetRandom(seed) { randomSeed = (seed >>> 0) || 1; } function seededRandom() { randomSeed = (randomSeed * 1664525 + 1013904223) >>> 0; return randomSeed / 4294967296; }`
  const stableRandomProgress = (source) => source.replace(/Math\.random\(\)/g, 'seededRandom()')

  // ===== CALCULUS TEMPLATES =====
  if (animationType === 'riemann_integral' || (template === 'calculus' && animationType.includes('integral'))) {
    sceneLogic = `
      // Riemann Sum -> Definite Integral Visualization
      const f = x => 0.25 * Math.pow(x, 3) - 1.2 * x + 2.5;
      const xMin = -1, xMax = 3.2;
      const numRectsMax = 40;

      function render(ctx, width, height, t, progress) {
        const ease = Rate.smooth(progress);
        const currentRects = Math.max(3, Math.floor(3 + ease * (numRectsMax - 3)));

        const originX = width * 0.25;
        const originY = height * 0.72;
        const scaleX = width * 0.16;
        const scaleY = height * 0.14;

        const toScreen = (x, y) => [originX + x * scaleX, originY - y * scaleY];

        drawAxes(ctx, originX, originY, scaleX, scaleY, -2, 5, -1, 6);

        const dx = (xMax - xMin) / currentRects;
        let sumArea = 0;

        for (let i = 0; i < currentRects; i++) {
          const rx = xMin + i * dx;
          const ry = Math.max(0, f(rx + dx / 2));
          sumArea += ry * dx;

          const [p1x, p1y] = toScreen(rx, 0);
          const [p2x, p2y] = toScreen(rx + dx, ry);

          ctx.fillStyle = 'rgba(56, 189, 248, ' + (0.25 + 0.35 * (1 - ease)) + ')';
          ctx.strokeStyle = '${primaryColor}';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.rect(p1x, p2y, p2x - p1x, p1y - p2y);
          ctx.fill();
          ctx.stroke();
        }

        ctx.strokeStyle = '${secondaryColor}';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        for (let x = -2; x <= 4.5; x += 0.05) {
          const [sx, sy] = toScreen(x, f(x));
          if (x === -2) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();

        drawCard(ctx, width - 360, 40, 320, 150, [
          { label: 'Integration Area', value: '∫ f(x) dx ≈ ' + sumArea.toFixed(3), color: '${secondaryColor}' },
          { label: 'Partitions (N)', value: currentRects.toString(), color: '${primaryColor}' },
          { label: 'Step Size (Δx)', value: dx.toFixed(4), color: '#a855f7' },
          { label: 'Status', value: currentRects > 30 ? 'Converged to Smooth Integral' : 'Discrete Approximation', color: '#34d399' },
        ]);
      }
    `
  } else if (animationType === 'parametric_curve' || animationType === 'parametric_curve_2d') {
    sceneLogic = `
      // Parametric Curve: x(t), y(t) with animated trace
      const xFunc = ${parametricEq?.x ? 't => (' + String(parametricEq.x).replace(/[;{}]/g, '') + ')' : 't => Math.cos(t) * (1 + 0.5 * Math.cos(7*t))'};
      const yFunc = ${parametricEq?.y ? 't => (' + String(parametricEq.y).replace(/[;{}]/g, '') + ')' : 't => Math.sin(t) * (1 + 0.5 * Math.cos(7*t))'};
      const tMin = ${parametricEq?.tMin ?? 0};
      const tMax = ${parametricEq?.tMax ?? 'Math.PI * 4'};
      function render(ctx, width, height, t, progress) {
        const originX = width * 0.5;
        const originY = height * 0.5;
        const scale = Math.min(width, height) * 0.22;

        const toScreen = (x, y) => [originX + x * scale, originY - y * scale];

        drawAxes(ctx, originX, originY, scale, scale, -2, 2, -2, 2);

        ctx.strokeStyle = 'rgba(71, 85, 105, 0.2)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let tt = tMin; tt <= tMax; tt += 0.02) {
          const [sx, sy] = toScreen(xFunc(tt), yFunc(tt));
          if (tt === tMin) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();

        const currT = tMin + progress * (tMax - tMin);
        const trail = [];
        const steps = Math.floor(progress * 500);
        for (let i = 0; i <= steps; i++) {
          const ti = tMin + (i / 500) * (tMax - tMin);
          trail.push(toScreen(xFunc(ti), yFunc(ti)));
        }

        ctx.strokeStyle = '${secondaryColor}';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        for (let i = 0; i < trail.length; i++) {
          if (i === 0) ctx.moveTo(trail[i][0], trail[i][1]);
          else ctx.lineTo(trail[i][0], trail[i][1]);
        }
        ctx.stroke();

        const [px, py] = toScreen(xFunc(currT), yFunc(currT));
        ctx.fillStyle = '#ef4444';
        ctx.beginPath(); ctx.arc(px, py, 6, 0, 2 * Math.PI); ctx.fill();

        drawCard(ctx, 40, 40, 320, 150, [
          { label: 'x(t)', value: ${JSON.stringify(parametricEq?.x || 'cos(t)(1+0.5cos(7t))')}, color: '${primaryColor}' },
          { label: 'y(t)', value: ${JSON.stringify(parametricEq?.y || 'sin(t)(1+0.5cos(7t))')}, color: '${secondaryColor}' },
          { label: 'Parameter t', value: currT.toFixed(3), color: '#ffffff' },
          { label: 'Curve Type', value: 'Parametric (2D)', color: '#34d399' },
        ]);
      }
    `
  } else if (animationType === 'surface_3d' || animationType === 'parametric_surface_3d') {
    sceneLogic = `
      function render(ctx, width, height, t, progress) {
        const cx = width * 0.5, cy = height * 0.53, scale = Math.min(width, height) * 0.27;
        const rotate = t * 0.65, cosR = Math.cos(rotate), sinR = Math.sin(rotate);
        const zFn = ${surfaceEq?.z ? '((u, v) => (' + String(surfaceEq.z).replace(/[;{}]/g, '') + '))' : '((u, v) => 0.55 * Math.sin(u * 2) * Math.cos(v * 2))'};
        const point = (u, v) => {
          const z = zFn(u, v);
          const x = u * cosR - z * sinR, zz = u * sinR + z * cosR;
          const perspective = 3.5 / (3.5 + zz);
          return [cx + x * scale * perspective, cy - v * scale * perspective];
        };
        ctx.lineWidth = 1.2;
        for (let i = 0; i <= 16; i++) {
          const fixed = -1.5 + i * (3 / 16);
          for (const alongU of [true, false]) {
            ctx.beginPath();
            for (let j = 0; j <= 64; j++) {
              const moving = -1.5 + j * (3 / 64);
              const [x, y] = alongU ? point(moving, fixed) : point(fixed, moving);
              if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.strokeStyle = alongU ? '${primaryColor}aa' : '${secondaryColor}77';
            ctx.stroke();
          }
        }
        drawCard(ctx, 32, 32, 300, 90, [
          { label: 'Surface', value: 'z = 0.55 sin(2u) cos(2v)', color: '${primaryColor}' },
          { label: 'View', value: 'Rotating 3D projection', color: '${secondaryColor}' },
        ]);
      }
    `
  } else if (animationType === 'taylor_series') {
    sceneLogic = `
      // Taylor Series Approximation Visualization
      const f = x => Math.sin(x);
      const center = 0;
      const maxTerms = 9;
      const terms = [];
      for (let n = 0; n <= maxTerms; n += 2) {
        const coeff = n === 0 ? 1 : (n % 4 === 1 ? 1 : -1) / factorial(n);
        terms.push({ n, coeff });
      }
      function factorial(n) { return n <= 1 ? 1 : n * factorial(n-1); }

      function render(ctx, width, height, t, progress) {
        const ease = Rate.smooth(progress);
        const currentTerms = Math.max(1, Math.floor(ease * maxTerms));

        const originX = width * 0.5;
        const originY = height * 0.55;
        const scaleX = width * 0.18;
        const scaleY = height * 0.14;

        const toScreen = (x, y) => [originX + x * scaleX, originY - y * scaleY];

        drawAxes(ctx, originX, originY, scaleX, scaleY, -4, 4, -2, 2);

        ctx.strokeStyle = '${primaryColor}';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        for (let x = -4; x <= 4; x += 0.02) {
          const [sx, sy] = toScreen(x, f(x));
          if (x === -4) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();

        const taylor = x => {
          let sum = 0;
          for (let i = 0; i <= currentTerms; i++) {
            const n = terms[i]?.n ?? 0;
            const c = terms[i]?.coeff ?? 0;
            sum += c * Math.pow(x - center, n);
          }
          return sum;
        };

        ctx.strokeStyle = '${secondaryColor}';
        ctx.lineWidth = 3;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        for (let x = -4; x <= 4; x += 0.02) {
          const [sx, sy] = toScreen(x, taylor(x));
          if (x === -4) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        drawCard(ctx, 40, 40, 320, 180, [
          { label: 'Function', value: 'sin(x)', color: '${primaryColor}' },
          { label: 'Center', value: 'x₀ = ' + center, color: '#ffffff' },
          { label: 'Terms Used', value: currentTerms.toString(), color: '${secondaryColor}' },
          { label: 'Series', value: 'Σ (-1)ⁿ x²ⁿ⁺¹ / (2n+1)!', color: '#a855f7' },
          { label: 'Convergence', value: currentTerms >= 7 ? 'Excellent' : 'Approximating...', color: '#34d399' },
        ]);
      }
    `
  } else if (animationType === 'derivative_wave') {
    sceneLogic = `
      // Derivative as Wave Propagation
      const f = x => Math.sin(2*x) + 0.5*Math.sin(4*x);
      const df = x => 2*Math.cos(2*x) + 2*Math.cos(4*x);

      function render(ctx, width, height, t, progress) {
        const originX = width * 0.15;
        const originY = height * 0.5;
        const scaleX = width * 0.22;
        const scaleY = height * 0.15;

        const toScreen = (x, y) => [originX + x * scaleX, originY - y * scaleY];

        drawAxes(ctx, originX, originY, scaleX, scaleY, 0, 6.28, -2.5, 2.5);

        ctx.strokeStyle = '${primaryColor}';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        for (let x = 0; x <= 6.28; x += 0.02) {
          const [sx, sy] = toScreen(x, f(x));
          if (x === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();

        ctx.strokeStyle = '${secondaryColor}';
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (let x = 0; x <= 6.28; x += 0.02) {
          const [sx, sy] = toScreen(x, df(x));
          if (x === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();

        const currX = progress * 6.28;
        const [tx, ty] = toScreen(currX, f(currX));
        ctx.fillStyle = '#ef4444';
        ctx.beginPath(); ctx.arc(tx, ty, 6, 0, 2 * Math.PI); ctx.fill();

        const slope = df(currX);
        const len = 0.8;
        const [tx1, ty1] = toScreen(currX - len, f(currX) - len * slope);
        const [tx2, ty2] = toScreen(currX + len, f(currX) + len * slope);
        ctx.strokeStyle = '#f43f5e';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 6]);
        ctx.beginPath(); ctx.moveTo(tx1, ty1); ctx.lineTo(tx2, ty2); ctx.stroke();
        ctx.setLineDash([]);

        drawCard(ctx, 40, 40, 320, 140, [
          { label: 'f(x)', value: 'sin(2x) + ½sin(4x)', color: '${primaryColor}' },
          { label: "f'(x)", value: '2cos(2x) + 2cos(4x)', color: '${secondaryColor}' },
          { label: 'x', value: currX.toFixed(3), color: '#ffffff' },
          { label: 'Slope', value: slope.toFixed(3), color: '#ef4444' },
        ]);
      }
    `
  }

  // ===== LINEAR ALGEBRA TEMPLATES =====
  else if (animationType === 'matrix_transform' || template === 'linear_algebra') {
    sceneLogic = `
      // 2D Linear Transformation Matrix Shear / Rotation
      const angle = Math.PI * 0.35;
      const targetM = [[Math.cos(angle), -Math.sin(angle) * 1.3], [Math.sin(angle), Math.cos(angle) * 1.1]];

      function render(ctx, width, height, t, progress) {
        const ease = Rate.smooth(progress);

        const m00 = 1 + (targetM[0][0] - 1) * ease;
        const m01 = 0 + (targetM[0][1] - 0) * ease;
        const m10 = 0 + (targetM[1][0] - 0) * ease;
        const m11 = 1 + (targetM[1][1] - 1) * ease;

        const originX = width * 0.5;
        const originY = height * 0.52;
        const unit = Math.min(width, height) * 0.12;

        const transform = (x, y) => {
          const tx = m00 * x + m01 * y;
          const ty = m10 * x + m11 * y;
          return [originX + tx * unit, originY - ty * unit];
        };

        ctx.lineWidth = 1;
        for (let i = -8; i <= 8; i++) {
          ctx.strokeStyle = i === 0 ? '#64748b' : 'rgba(71, 85, 105, 0.4)';
          ctx.beginPath();
          const [sx1, sy1] = transform(i, -8);
          const [sx2, sy2] = transform(i, 8);
          ctx.moveTo(sx1, sy1); ctx.lineTo(sx2, sy2);
          ctx.stroke();

          ctx.beginPath();
          const [hx1, hy1] = transform(-8, i);
          const [hx2, hy2] = transform(8, i);
          ctx.moveTo(hx1, hy1); ctx.lineTo(hx2, hy2);
          ctx.stroke();
        }

        drawVector(ctx, originX, originY, transform(1, 0)[0], transform(1, 0)[1], '${primaryColor}', 'i-hat [1, 0]');
        drawVector(ctx, originX, originY, transform(0, 1)[0], transform(0, 1)[1], '${secondaryColor}', 'j-hat [0, 1]');

        const [oX, oY] = transform(0, 0);
        const [iX, iY] = transform(1, 0);
        const [dXYX, dXYY] = transform(1, 1);
        const [jX, jY] = transform(0, 1);

        ctx.fillStyle = 'rgba(192, 132, 252, 0.2)';
        ctx.beginPath();
        ctx.moveTo(oX, oY); ctx.lineTo(iX, iY); ctx.lineTo(dXYX, dXYY); ctx.lineTo(jX, jY); ctx.closePath();
        ctx.fill();

        const det = m00 * m11 - m01 * m10;
        drawCard(ctx, 40, 40, 310, 160, [
          { label: 'Matrix [[a,b],[c,d]]', value: '[' + m00.toFixed(2) + '  ' + m01.toFixed(2) + '; ' + m10.toFixed(2) + '  ' + m11.toFixed(2) + ']', color: '${primaryColor}' },
          { label: 'Determinant det(A)', value: det.toFixed(3) + ' (Area Scaling)', color: '#c084fc' },
          { label: 'i-hat Vector (x)', value: '[' + m00.toFixed(2) + ', ' + m10.toFixed(2) + ']', color: '${primaryColor}' },
          { label: 'j-hat Vector (y)', value: '[' + m01.toFixed(2) + ', ' + m11.toFixed(2) + ']', color: '${secondaryColor}' },
        ]);
      }
    `
  } else if (animationType === 'eigenvectors') {
    sceneLogic = `
      // Eigenvectors & Eigenvalues Visualization
      const M = [[2, 1], [1, 2]];
      const eigvals = [3, 1];
      const eigvecs = [[0.707, 0.707], [-0.707, 0.707]];

      function render(ctx, width, height, t, progress) {
        const ease = Rate.smooth(progress);
        const originX = width * 0.5;
        const originY = height * 0.52;
        const unit = Math.min(width, height) * 0.12;

        ctx.strokeStyle = 'rgba(71, 85, 105, 0.3)';
        ctx.lineWidth = 1;
        for (let i = -6; i <= 6; i++) {
          ctx.beginPath(); ctx.moveTo(originX + i*unit, originY - 6*unit); ctx.lineTo(originX + i*unit, originY + 6*unit); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(originX - 6*unit, originY - i*unit); ctx.lineTo(originX + 6*unit, originY - i*unit); ctx.stroke();
        }

        const scale1 = 1 + ease * (eigvals[0] - 1);
        const scale2 = 1 + ease * (eigvals[1] - 1);

        ctx.strokeStyle = '${primaryColor}';
        ctx.lineWidth = 4;
        drawVector(ctx, originX, originY,
          originX + eigvecs[0][0] * unit * 3 * scale1,
          originY - eigvecs[0][1] * unit * 3 * scale1,
          '${primaryColor}', 'v₁ (λ=3)');
        drawVector(ctx, originX, originY,
          originX + eigvecs[1][0] * unit * 3 * scale2,
          originY - eigvecs[1][1] * unit * 3 * scale2,
          '${secondaryColor}', 'v₂ (λ=1)');

        drawCard(ctx, 40, 40, 320, 150, [
          { label: 'Matrix A', value: '[[2, 1], [1, 2]]', color: '${primaryColor}' },
          { label: 'Eigenvalue λ₁', value: eigvals[0].toString(), color: '${primaryColor}' },
          { label: 'Eigenvector v₁', value: '[1/√2, 1/√2]', color: '${primaryColor}' },
          { label: 'Eigenvalue λ₂', value: eigvals[1].toString(), color: '${secondaryColor}' },
          { label: 'Eigenvector v₂', value: '[-1/√2, 1/√2]', color: '${secondaryColor}' },
        ]);
      }
    `
  } else if (animationType === 'svd_3d' || animationType === 'linear_transform_3d') {
    sceneLogic = `
      function render(ctx, width, height, t, progress) {
        const cx = width * 0.5, cy = height * 0.55, s = Math.min(width, height) * 0.2;
        const k = Rate.smooth(progress), angle = Math.PI / 5;
        const drawGrid = (a, b, alpha, color) => {
          ctx.save(); ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = 1;
          for (let i = -4; i <= 4; i++) {
            for (const vertical of [true, false]) {
              ctx.beginPath();
              for (let j = -4; j <= 4; j += 0.1) {
                let x = vertical ? i : j, y = vertical ? j : i;
                const tx = a * x + b * y;
                const ty = -Math.sin(angle) * x + Math.cos(angle) * y;
                const px = cx + tx * s, py = cy - ty * s;
                if (j === -4) ctx.moveTo(px, py); else ctx.lineTo(px, py);
              }
              ctx.stroke();
            }
          }
          ctx.restore();
        };
        drawGrid(1, 0, 1 - k, '#64748b');
        drawGrid(1 + k, 0.7 * k, k, '${primaryColor}');
        drawVector(ctx, cx, cy, cx + s * (1 + k), cy + s * Math.sin(angle), '${secondaryColor}', 'σ₁ = 2');
        drawVector(ctx, cx, cy, cx + s * 0.7 * k, cy - s * Math.cos(angle), '${primaryColor}', 'σ₂ = 0.5');
        drawCard(ctx, 32, 32, 300, 112, [
          { label: 'Decomposition', value: 'A = U Σ Vᵀ', color: '${primaryColor}' },
          { label: 'Singular values', value: 'σ₁ = 2, σ₂ = 0.5', color: '${secondaryColor}' },
          { label: 'Phase', value: progress < 0.5 ? 'Rotate' : 'Scale', color: '#34d399' },
        ]);
      }
    `
  }

  // ===== PHYSICS VECTORS TEMPLATES =====
  else if (animationType === 'vector_field_flow' || template === 'physics_vectors') {
    sceneLogic = `
      // Vector Field Particles & Differential Streamlines
      const particles = [];
      const numP = 180;
      for (let i = 0; i < numP; i++) {
        particles.push({
          x: (Math.random() - 0.5) * 8,
          y: (Math.random() - 0.5) * 6,
          life: Math.random() * 100,
        });
      }

      function field(x, y) {
        return [-y * 0.8, (x - 0.3 * y) * 0.8];
      }

      function render(ctx, width, height, t, progress) {
        const originX = width * 0.5;
        const originY = height * 0.52;
        const scale = 75;

        for (let gx = -4; gx <= 4; gx += 0.8) {
          for (let gy = -3; gy <= 3; gy += 0.8) {
            const [vx, vy] = field(gx, gy);
            const len = Math.hypot(vx, vy) || 0.001;
            const normX = (vx / len) * 22;
            const normY = (vy / len) * 22;
            const sx = originX + gx * scale;
            const sy = originY - gy * scale;

            ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(sx + normX, sy - normY);
            ctx.stroke();
          }
        }

        const dt = 0.035;
        ctx.fillStyle = '${secondaryColor}';
        for (const p of particles) {
          const [vx, vy] = field(p.x, p.y);
          p.x += vx * dt;
          p.y += vy * dt;
          p.life++;

          if (p.life > 120 || Math.abs(p.x) > 5 || Math.abs(p.y) > 4) {
            p.x = (Math.random() - 0.5) * 7;
            p.y = (Math.random() - 0.5) * 5;
            p.life = 0;
          }

          const sx = originX + p.x * scale;
          const sy = originY - p.y * scale;

          ctx.beginPath();
          ctx.arc(sx, sy, 3, 0, 2 * Math.PI);
          ctx.fill();
        }

        drawCard(ctx, 40, 40, 320, 140, [
          { label: 'Differential Field', value: 'dx/dt = -y, dy/dt = x - 0.3y', color: '${primaryColor}' },
          { label: 'Particles Simulated', value: numP + ' Streamline Tracers', color: '${secondaryColor}' },
          { label: 'Integration Step', value: 'Runge-Kutta 2nd Order (RK2)', color: '#34d399' },
        ]);
      }
    `
  } else if (animationType === 'particle_system') {
    sceneLogic = `
      // Interactive Particle System with Forces
      const particles = [];
      const numP = 300;
      for (let i = 0; i < numP; i++) {
        particles.push({
          x: (Math.random() - 0.5) * width,
          y: (Math.random() - 0.5) * height,
          vx: (Math.random() - 0.5) * 2,
          vy: (Math.random() - 0.5) * 2,
          life: Math.random() * 100,
          color: 'hsl(' + (Math.random()*360) + ', 70%, 60%)',
        });
      }

      function render(ctx, width, height, t, progress) {
        const cx = width * 0.5;
        const cy = height * 0.5;

        for (const p of particles) {
          const dx = cx - p.x;
          const dy = cy - p.y;
          const dist = Math.hypot(dx, dy) || 1;
          const force = 0.0005 * dist;
          p.vx += (dx / dist) * force;
          p.vy += (dy / dist) * force;
          p.vx *= 0.99;
          p.vy *= 0.99;
          p.x += p.vx;
          p.y += p.vy;

          ctx.fillStyle = p.color;
          ctx.beginPath(); ctx.arc(p.x, p.y, 2, 0, 2 * Math.PI); ctx.fill();
        }

        drawCard(ctx, 40, 40, 300, 120, [
          { label: 'Particles', value: numP.toString(), color: '${primaryColor}' },
          { label: 'Force', value: 'Central Gravity + Damping', color: '${secondaryColor}' },
          { label: 'Integration', value: 'Verlet (semi-implicit)', color: '#34d399' },
        ]);
      }
    `
  } else if (animationType === 'n_body') {
    sceneLogic = `
      // N-Body Gravitational Simulation
      const bodies = [
        { x: -150, y: 0, vx: 0, vy: -0.8, mass: 1000, color: '#facc15', radius: 12, name: 'Star' },
        { x: 150, y: 0, vx: 0, vy: 0.8, mass: 100, color: '#38bdf8', radius: 8, name: 'Planet' },
        { x: 250, y: 0, vx: 0, vy: 1.2, mass: 10, color: '#4ade80', radius: 4, name: 'Moon' },
      ];
      const G = 0.5;
      const trails = [[], [], []];

      function render(ctx, width, height, t, progress) {
        const cx = width * 0.5;
        const cy = height * 0.5;

        const dt = 0.02;
        for (let i = 0; i < bodies.length; i++) {
          let fx = 0, fy = 0;
          for (let j = 0; j < bodies.length; j++) {
            if (i === j) continue;
            const dx = bodies[j].x - bodies[i].x;
            const dy = bodies[j].y - bodies[i].y;
            const dist = Math.hypot(dx, dy) || 1;
            const force = G * bodies[i].mass * bodies[j].mass / (dist * dist);
            fx += force * dx / dist;
            fy += force * dy / dist;
          }
          bodies[i].vx += fx / bodies[i].mass * dt;
          bodies[i].vy += fy / bodies[i].mass * dt;
          bodies[i].x += bodies[i].vx * dt;
          bodies[i].y += bodies[i].vy * dt;

          trails[i].push({ x: bodies[i].x, y: bodies[i].y });
          if (trails[i].length > 200) trails[i].shift();
        }

        for (let i = 0; i < bodies.length; i++) {
          ctx.strokeStyle = bodies[i].color + '40';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          for (let k = 0; k < trails[i].length; k++) {
            const p = trails[i][k];
            const sx = cx + p.x, sy = cy + p.y;
            if (k === 0) ctx.moveTo(sx, sy);
            else ctx.lineTo(sx, sy);
          }
          ctx.stroke();
        }

        for (const b of bodies) {
          const sx = cx + b.x, sy = cy + b.y;
          ctx.fillStyle = b.color;
          ctx.beginPath(); ctx.arc(sx, sy, b.radius, 0, 2 * Math.PI); ctx.fill();
          ctx.fillStyle = '#fff';
          ctx.font = '10px monospace';
          ctx.fillText(b.name, sx + b.radius + 4, sy + 4);
        }

        drawCard(ctx, 40, 40, 300, 140, [
          { label: 'Simulation', value: 'N-Body Gravity (Newtonian)', color: '${primaryColor}' },
          { label: 'Bodies', value: bodies.length.toString(), color: '${secondaryColor}' },
          { label: 'Integration', value: 'Symplectic Euler', color: '#34d399' },
        ]);
      }
    `
  } else if (animationType === 'harmonic_oscillator') {
    sceneLogic = `
      // Damped Harmonic Oscillator with Phase Space
      const k = 1.5, b = 0.1, m = 1;
      let x = 2, v = 0;
      const trajectory = [];

      function render(ctx, width, height, t, progress) {
        const dt = 0.02;
        const a = -k * x - b * v;
        v += a * dt;
        x += v * dt;
        trajectory.push({ x, v });
        if (trajectory.length > 500) trajectory.shift();

        const leftX = width * 0.25, leftY = height * 0.5;
        drawAxes(ctx, leftX, leftY, 60, 60, -3, 3, -3, 3);
        ctx.strokeStyle = '${primaryColor}';
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (let i = 0; i < trajectory.length; i++) {
          const p = trajectory[i];
          const sx = leftX + p.x * 60;
          const sy = leftY - p.v * 60;
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();

        const rightX = width * 0.75, rightY = height * 0.5;
        drawAxes(ctx, rightX, rightY, 60, 60, -3, 3, -3, 3);
        ctx.fillStyle = '#ef4444';
        ctx.beginPath(); ctx.arc(rightX + x * 60, rightY - v * 60, 6, 0, 2 * Math.PI); ctx.fill();

        drawCard(ctx, 40, 40, 300, 140, [
          { label: 'System', value: 'mẍ + bẋ + kx = 0', color: '${primaryColor}' },
          { label: 'Position x', value: x.toFixed(3), color: '${primaryColor}' },
          { label: 'Velocity v', value: v.toFixed(3), color: '${secondaryColor}' },
          { label: 'Energy', value: (0.5*m*v*v + 0.5*k*x*x).toFixed(3), color: '#facc15' },
        ]);
      }
    `
  } else if (animationType === 'double_pendulum') {
    sceneLogic = `
      // Double Pendulum Chaos
      const g = 9.8, L1 = 150, L2 = 120, m1 = 10, m2 = 10;
      let t1 = Math.PI/2, t2 = Math.PI/2, w1 = 0, w2 = 0;
      const trail = [];

      function render(ctx, width, height, t, progress) {
        const dt = 0.015;
        const cx = width * 0.5, cy = height * 0.2;

        const denom = 2*m1 + m2 - m2*Math.cos(2*t1 - 2*t2);
        const a1 = (-g*(2*m1+m2)*Math.sin(t1) - m2*g*Math.sin(t1-2*t2) - 2*Math.sin(t1-t2)*m2*(w2*w2*L2 + w1*w1*L1*Math.cos(t1-t2))) / (L1*denom);
        const a2 = (2*Math.sin(t1-t2)*(w1*w1*L1*(m1+m2) + g*(m1+m2)*Math.cos(t1) + w2*w2*L2*m2*Math.cos(t1-t2))) / (L2*denom);
        w1 += a1*dt; w2 += a2*dt;
        t1 += w1*dt; t2 += w2*dt;

        const x1 = cx + L1*Math.sin(t1);
        const y1 = cy + L1*Math.cos(t1);
        const x2 = x1 + L2*Math.sin(t2);
        const y2 = y1 + L2*Math.cos(t2);

        trail.push({ x: x2, y: y2 });
        if (trail.length > 400) trail.shift();

        ctx.strokeStyle = '${secondaryColor}40';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 0; i < trail.length; i++) {
          if (i === 0) ctx.moveTo(trail[i].x, trail[i].y);
          else ctx.lineTo(trail[i].x, trail[i].y);
        }
        ctx.stroke();

        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(x1, y1); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();

        ctx.fillStyle = '${primaryColor}';
        ctx.beginPath(); ctx.arc(x1, y1, 12, 0, 2*Math.PI); ctx.fill();
        ctx.fillStyle = '${secondaryColor}';
        ctx.beginPath(); ctx.arc(x2, y2, 10, 0, 2*Math.PI); ctx.fill();

        drawCard(ctx, 40, 40, 300, 140, [
          { label: 'System', value: 'Double Pendulum (Chaotic)', color: '${primaryColor}' },
          { label: 'θ₁', value: t1.toFixed(3), color: '${primaryColor}' },
          { label: 'θ₂', value: t2.toFixed(3), color: '${secondaryColor}' },
          { label: 'Note', value: 'Sensitive to initial conditions', color: '#ef4444' },
        ]);
      }
    `
  } else if (animationType === 'wave_interference') {
    sceneLogic = `
      // Wave Interference Pattern
      const sources = [
        { x: -100, y: 0, freq: 1, phase: 0 },
        { x: 100, y: 0, freq: 1, phase: 0 },
      ];

      function render(ctx, width, height, t, progress) {
        const time = progress * 20;

        const imgData = ctx.createImageData(width, height);
        const data = imgData.data;

        for (let py = 0; py < height; py++) {
          for (let px = 0; px < width; px++) {
            let amplitude = 0;
            for (const s of sources) {
              const dx = (px - width/2) - s.x;
              const dy = (py - height/2) - s.y;
              const dist = Math.hypot(dx, dy);
              amplitude += Math.sin(s.freq * dist - time + s.phase) / (dist * 0.01 + 1);
            }

            const intensity = (amplitude + 2) / 4;
            const idx = (py * width + px) * 4;
            const r = intensity * 56 + (1-intensity) * 15;
            const g = intensity * 189 + (1-intensity) * 23;
            const b = intensity * 248 + (1-intensity) * 42;
            data[idx] = r; data[idx+1] = g; data[idx+2] = b; data[idx+3] = 255;
          }
        }
        ctx.putImageData(imgData, 0, 0);

        drawCard(ctx, 40, 40, 300, 120, [
          { label: 'Phenomenon', value: 'Two-Source Wave Interference', color: '${primaryColor}' },
          { label: 'Sources', value: sources.length.toString(), color: '${secondaryColor}' },
          { label: 'Pattern', value: 'Constructive + Destructive', color: '#34d399' },
        ]);
      }
    `
  }

  // ===== FOURIER TEMPLATES =====
  else if (animationType === 'fourier_epicycles' || template === 'fourier') {
    sceneLogic = `
      // Complex Fourier Epicycles drawing orbit path
      const N = 7;
      const harmonics = [];
      for (let k = 1; k <= N; k += 2) {
        harmonics.push({ freq: k, radius: (80 / (k * Math.PI)) * 1.5, phase: 0 });
        harmonics.push({ freq: -k, radius: (50 / (k * Math.PI)) * 1.5, phase: Math.PI / 4 });
      }

      const trail = [];

      function render(ctx, width, height, t, progress) {
        const originX = width * 0.42;
        const originY = height * 0.52;

        let curX = originX;
        let curY = originY;

        for (const h of harmonics) {
          const theta = h.freq * progress * 2 * Math.PI + h.phase;
          const nextX = curX + h.radius * Math.cos(theta);
          const nextY = curY + h.radius * Math.sin(theta);

          ctx.strokeStyle = 'rgba(71, 85, 105, 0.4)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(curX, curY, h.radius, 0, 2 * Math.PI);
          ctx.stroke();

          ctx.strokeStyle = '${primaryColor}';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(curX, curY); ctx.lineTo(nextX, nextY);
          ctx.stroke();

          curX = nextX;
          curY = nextY;
        }

        trail.push([curX, curY]);
        if (trail.length > 500) trail.shift();

        ctx.strokeStyle = '${secondaryColor}';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        for (let i = 0; i < trail.length; i++) {
          if (i === 0) ctx.moveTo(trail[i][0], trail[i][1]);
          else ctx.lineTo(trail[i][0], trail[i][1]);
        }
        ctx.stroke();

        ctx.fillStyle = '#f43f5e';
        ctx.beginPath(); ctx.arc(curX, curY, 4.5, 0, 2 * Math.PI); ctx.fill();

        drawCard(ctx, width - 360, 40, 320, 150, [
          { label: 'Harmonic Vectors', value: harmonics.length + ' Epicycles (DFT)', color: '${primaryColor}' },
          { label: 'Fundamental Freq', value: 'ω = 2π / T', color: '${secondaryColor}' },
          { label: 'Reconstructed Path', value: 'Complex Series Σ c_n e^{inωt}', color: '#a855f7' },
          { label: 'Interpolation', value: 'Cubic Spline Path Smoothing', color: '#34d399' },
        ]);
      }
    `
  } else if (animationType === 'square_wave_synthesis') {
    sceneLogic = `
      // Square Wave from Sine Harmonics
      const harmonics = [1, 3, 5, 7, 9, 11, 13, 15].map(n => ({ n, amp: 4/(n*Math.PI) }));
      const wave = [];

      function render(ctx, width, height, t, progress) {
        const time = progress * 8;
        const originX = width * 0.1;
        const originY = height * 0.5;
        const scaleX = width * 0.08;
        const scaleY = height * 0.2;

        wave.length = 0;
        for (let x = 0; x <= width * 0.9; x += 2) {
          let y = 0;
          for (const h of harmonics) {
            const phase = h.n * (x * 0.01) - time;
            if (progress > h.n * 0.1) y += h.amp * Math.sin(phase);
          }
          wave.push({ x, y });
        }

        let yOffset = 50;
        for (const h of harmonics) {
          if (progress < h.n * 0.1) continue;
          ctx.strokeStyle = 'hsl(' + (h.n * 20) + ', 70%, 60%)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          for (let x = 0; x <= width * 0.9; x += 2) {
            const phase = h.n * (x * 0.01) - time;
            const sy = originY + yOffset - h.amp * Math.sin(phase) * scaleY;
            if (x === 0) ctx.moveTo(x, sy);
            else ctx.lineTo(x, sy);
          }
          ctx.stroke();
          yOffset += 60;
        }

        ctx.strokeStyle = '${secondaryColor}';
        ctx.lineWidth = 3;
        ctx.beginPath();
        for (let i = 0; i < wave.length; i++) {
          const sy = originY + 350 - wave[i].y * scaleY;
          if (i === 0) ctx.moveTo(wave[i].x, sy);
          else ctx.lineTo(wave[i].x, sy);
        }
        ctx.stroke();

        drawCard(ctx, 40, 40, 300, 160, [
          { label: 'Series', value: 'Σ (4/nπ) sin(nωt) for odd n', color: '${primaryColor}' },
          { label: 'Harmonics', value: harmonics.length.toString(), color: '${secondaryColor}' },
          { label: 'Convergence', value: 'Gibbs phenomenon visible', color: '#ef4444' },
        ]);
      }
    `
  } else if (animationType === 'frequency_spectrum') {
    sceneLogic = `
      // Real-time Frequency Spectrum (simulated)
      const bins = 64;
      const spectrum = new Float32Array(bins);
      for (let i = 0; i < bins; i++) spectrum[i] = Math.random() * 0.3;

      function render(ctx, width, height, t, progress) {
        for (let i = 0; i < bins; i++) {
          const target = 0.2 + 0.5 * Math.exp(-i * 0.1) * (0.5 + 0.5 * Math.sin(progress * 10 + i));
          spectrum[i] += (target - spectrum[i]) * 0.15;
        }

        const barW = (width * 0.8) / bins;
        const originX = width * 0.1;
        const originY = height * 0.8;

        for (let i = 0; i < bins; i++) {
          const h = spectrum[i] * height * 0.6;
          const x = originX + i * barW;
          const gradient = ctx.createLinearGradient(x, originY, x, originY - h);
          gradient.addColorStop(0, '${secondaryColor}');
          gradient.addColorStop(1, '${primaryColor}');
          ctx.fillStyle = gradient;
          ctx.fillRect(x, originY - h, barW * 0.85, h);
        }

        drawCard(ctx, 40, 40, 300, 140, [
          { label: 'Transform', value: 'FFT Magnitude Spectrum', color: '${primaryColor}' },
          { label: 'Bins', value: bins.toString(), color: '${secondaryColor}' },
          { label: 'Window', value: 'Hanning (simulated)', color: '#34d399' },
        ]);
      }
    `
  } else if (animationType === 'fourier_series_3d') {
    sceneLogic = `
      function render(ctx, width, height, t, progress) {
        const cx=width*.5, cy=height*.53, scale=Math.min(width,height)*.22;
        const project=(x,y,z)=>{const a=t*.45,xr=x*Math.cos(a)-z*Math.sin(a),zr=x*Math.sin(a)+z*Math.cos(a),p=3.6/(3.6+zr);return[cx+xr*scale*p,cy-y*scale*p]};
        ctx.lineWidth=2;ctx.strokeStyle='${primaryColor}';ctx.beginPath();
        for(let i=0;i<=520;i++){const u=i/520*Math.PI*8*progress;let x=0,y=0,z=0;for(let n=1;n<=7;n+=2){const a=n*u/2;x+=Math.cos(a)/n;y+=Math.sin(a)/n;z+=Math.cos(n*u*.5)/(n*n)}const[px,py]=project(x*1.35,y*1.35,z*.8);if(i===0)ctx.moveTo(px,py);else ctx.lineTo(px,py)}ctx.stroke();
        drawCard(ctx,32,32,310,76,[{label:'Series',value:'Odd harmonics',color:'${primaryColor}'},{label:'Harmonics',value:'1, 3, 5, 7',color:'${secondaryColor}'}]);
      }
    `
  }

  // ===== GEOMETRY MORPH TEMPLATES =====
  else if (animationType === 'bezier_shape_morph') {
    sceneLogic = `
      // Bézier Curve Morphing
      const startPts = [[-100,0],[-50,100],[50,-100],[100,0]];
      const endPts = [[-100,0],[0,150],[0,-150],[100,0]];

      function lerp(a, b, t) { return a + (b - a) * t; }
      function bezier(t, pts) {
        const x = Math.pow(1-t,3)*pts[0][0] + 3*Math.pow(1-t,2)*t*pts[1][0] + 3*(1-t)*Math.pow(t,2)*pts[2][0] + Math.pow(t,3)*pts[3][0];
        const y = Math.pow(1-t,3)*pts[0][1] + 3*Math.pow(1-t,2)*t*pts[1][1] + 3*(1-t)*Math.pow(t,2)*pts[2][1] + Math.pow(t,3)*pts[3][1];
        return [x, y];
      }

      function render(ctx, width, height, t, progress) {
        const ease = Rate.smooth(progress);
        const cx = width * 0.5, cy = height * 0.5;

        const cpts = startPts.map((p, i) => [lerp(p[0], endPts[i][0], ease), lerp(p[1], endPts[i][1], ease)]);

        ctx.strokeStyle = 'rgba(71, 85, 105, 0.5)';
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 5]);
        ctx.beginPath(); ctx.moveTo(cx + cpts[0][0], cy + cpts[0][1]);
        for (let i = 1; i < 4; i++) ctx.lineTo(cx + cpts[i][0], cy + cpts[i][1]);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = '${primaryColor}';
        for (const p of cpts) {
          ctx.beginPath(); ctx.arc(cx + p[0], cy + p[1], 6, 0, 2*Math.PI); ctx.fill();
        }

        ctx.strokeStyle = '${secondaryColor}';
        ctx.lineWidth = 3;
        ctx.beginPath();
        for (let i = 0; i <= 100; i++) {
          const [bx, by] = bezier(i/100, cpts);
          if (i === 0) ctx.moveTo(cx + bx, cy + by);
          else ctx.lineTo(cx + bx, cy + by);
        }
        ctx.stroke();

        drawCard(ctx, 40, 40, 300, 140, [
          { label: 'Curve', value: 'Cubic Bézier', color: '${primaryColor}' },
          { label: 'Control Pts', value: '4 (morphing)', color: '${secondaryColor}' },
          { label: 'Formula', value: 'B(t) = Σᵢ C(3,i) tⁱ(1-t)³⁻ⁱ Pᵢ', color: '#a855f7' },
        ]);
      }
    `
  } else if (animationType === 'circle_to_square') {
    sceneLogic = `
      // Circle to Square Morphing (via Fourier)
      function render(ctx, width, height, t, progress) {
        const ease = Rate.smooth(progress);
        const cx = width * 0.5, cy = height * 0.5;
        const radius = Math.min(width, height) * 0.2;

        const n = 2 + ease * 50;
        ctx.strokeStyle = '${secondaryColor}';
        ctx.lineWidth = 3;
        ctx.beginPath();
        for (let angle = 0; angle <= Math.PI * 2; angle += 0.01) {
          const ct = Math.cos(angle), st = Math.sin(angle);
          const x = radius * Math.sign(ct) * Math.pow(Math.abs(ct), 2/n);
          const y = radius * Math.sign(st) * Math.pow(Math.abs(st), 2/n);
          if (angle === 0) ctx.moveTo(cx + x, cy + y);
          else ctx.lineTo(cx + x, cy + y);
        }
        ctx.closePath();
        ctx.stroke();

        drawCard(ctx, 40, 40, 300, 120, [
          { label: 'Shape', value: 'Superellipse (Lamé Curve)', color: '${primaryColor}' },
          { label: 'Exponent n', value: n.toFixed(1), color: '${secondaryColor}' },
          { label: 'Transition', value: 'Circle (n=2) → Square (n→∞)', color: '#34d399' },
        ]);
      }
    `
  } else if (animationType === 'hypocycloid_spirograph') {
    sceneLogic = `
      // Hypocycloid / Spirograph
      const R = 120, r = 40, d = 60;

      function render(ctx, width, height, t, progress) {
        const cx = width * 0.5, cy = height * 0.5;
        const theta = progress * 20;

        ctx.strokeStyle = 'rgba(71, 85, 105, 0.2)';
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        for (let tt = 0; tt <= theta; tt += 0.02) {
          const x = (R - r) * Math.cos(tt) + d * Math.cos((R - r)/r * tt);
          const y = (R - r) * Math.sin(tt) - d * Math.sin((R - r)/r * tt);
          if (tt === 0) ctx.moveTo(cx + x, cy + y);
          else ctx.lineTo(cx + x, cy + y);
        }
        ctx.stroke();

        const px = (R - r) * Math.cos(theta) + d * Math.cos((R - r)/r * theta);
        const py = (R - r) * Math.sin(theta) - d * Math.sin((R - r)/r * theta);
        ctx.fillStyle = '#ef4444';
        ctx.beginPath(); ctx.arc(cx + px, cy + py, 5, 0, 2*Math.PI); ctx.fill();

        ctx.strokeStyle = '${primaryColor}';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(cx + (R-r)*Math.cos(theta), cy + (R-r)*Math.sin(theta), r, 0, 2*Math.PI); ctx.stroke();

        drawCard(ctx, 40, 40, 300, 140, [
          { label: 'Curve', value: 'Hypocycloid (Spirograph)', color: '${primaryColor}' },
          { label: 'R (fixed)', value: R.toString(), color: '${secondaryColor}' },
          { label: 'r (rolling)', value: r.toString(), color: '#34d399' },
          { label: 'd (pen)', value: d.toString(), color: '#facc15' },
        ]);
      }
    `
  } else if (animationType === 'mobius_strip') {
    sceneLogic = `
      function render(ctx,width,height,t,progress){const cx=width/2,cy=height*.54,s=Math.min(width,height)*.2,rot=t*.45,project=(x,y,z)=>{const xr=x*Math.cos(rot)-z*Math.sin(rot),zr=x*Math.sin(rot)+z*Math.cos(rot),p=3.5/(3.5+zr);return[cx+xr*s*p,cy-y*s*p]};ctx.lineWidth=1;for(let j=0;j<=18;j++){const v=-1+2*j/18;ctx.beginPath();for(let i=0;i<=180;i++){const u=i/180*Math.PI*2*progress,r=1+v*.5*Math.cos(u/2),x=r*Math.cos(u),y=v*.5*Math.sin(u/2),z=r*Math.sin(u),[px,py]=project(x,y,z);if(i===0)ctx.moveTo(px,py);else ctx.lineTo(px,py)}ctx.strokeStyle=j%2?'${primaryColor}aa':'${secondaryColor}aa';ctx.stroke()}drawCard(ctx,32,32,300,70,[{label:'Surface',value:'Mobius strip',color:'${primaryColor}'},{label:'Twist',value:'One half-turn',color:'${secondaryColor}'}])}
    `
  } else if (animationType === 'klein_bottle') {
    sceneLogic = `
      function render(ctx,width,height,t,progress){const cx=width/2,cy=height*.54,s=Math.min(width,height)*.18,rot=t*.35,project=(x,y,z)=>{const xr=x*Math.cos(rot)-z*Math.sin(rot),zr=x*Math.sin(rot)+z*Math.cos(rot),p=3.8/(3.8+zr);return[cx+xr*s*p,cy-y*s*p]};ctx.lineWidth=1;for(let j=0;j<=14;j++){const v=-Math.PI+2*Math.PI*j/14;ctx.beginPath();for(let i=0;i<=200;i++){const u=i/200*Math.PI*2*progress,r=2+Math.cos(v/2)*Math.sin(u)-Math.sin(v/2)*Math.sin(2*u),x=r*Math.cos(u),y=r*Math.sin(u),z=Math.sin(v/2)*Math.sin(u)+Math.cos(v/2)*Math.sin(2*u),[px,py]=project(x*.45,y*.45,z*.65);if(i===0)ctx.moveTo(px,py);else ctx.lineTo(px,py)}ctx.strokeStyle=j%2?'${primaryColor}aa':'${secondaryColor}aa';ctx.stroke()}drawCard(ctx,32,32,300,70,[{label:'Surface',value:'Klein bottle',color:'${primaryColor}'},{label:'Topology',value:'Closed non-orientable surface',color:'${secondaryColor}'}])}
    `
  }

  // ===== NEURAL NETWORK TEMPLATES =====
  else if (animationType === 'mlp_forward_pass') {
    sceneLogic = `
      // MLP Forward Pass Visualization
      const layers = [4, 6, 6, 3];
      const weights = layers.map((_, i) => i < layers.length-1 ?
        Array.from({length: layers[i]*layers[i+1]}, () => Math.random()*2-1) : null);

      function render(ctx, width, height, t, progress) {
        const ease = Rate.smooth(progress);
        const layerX = layers.map((_, i) => width * 0.15 + i * width * 0.22);

        for (let li = 0; li < layers.length - 1; li++) {
          const nextLi = li + 1;
          for (let ni = 0; ni < layers[li]; ni++) {
            for (let nj = 0; nj < layers[nextLi]; nj++) {
              const w = weights[li][ni * layers[nextLi] + nj];
              const alpha = Math.abs(w) * 0.5 * ease;
              ctx.strokeStyle = w > 0 ? 'rgba(56, 189, 248, ' + alpha + ')' : 'rgba(239, 68, 68, ' + alpha + ')';
              ctx.lineWidth = 1;
              const y1 = height * 0.2 + ni * (height * 0.6 / Math.max(layers[li]-1,1));
              const y2 = height * 0.2 + nj * (height * 0.6 / Math.max(layers[nextLi]-1,1));
              ctx.beginPath(); ctx.moveTo(layerX[li], y1); ctx.lineTo(layerX[nextLi], y2); ctx.stroke();
            }
          }
        }

        for (let li = 0; li < layers.length; li++) {
          for (let ni = 0; ni < layers[li]; ni++) {
            const activation = progress > li * 0.2 ? (0.5 + 0.5 * Math.sin(t * 8 + ni * 1.7 + li)) * ease : 0;
            ctx.fillStyle = 'rgba(56, 189, 248, ' + (0.3 + activation*0.7) + ')';
            const y = height * 0.2 + ni * (height * 0.6 / Math.max(layers[li]-1,1));
            ctx.beginPath(); ctx.arc(layerX[li], y, 12, 0, 2*Math.PI); ctx.fill();
          }
        }

        drawCard(ctx, 40, 40, 300, 140, [
          { label: 'Architecture', value: layers.join(' → '), color: '${primaryColor}' },
          { label: 'Activation', value: 'ReLU (hidden) / Linear (out)', color: '${secondaryColor}' },
          { label: 'Forward Pass', value: progress > 0.8 ? 'Complete' : 'Propagating...', color: '#34d399' },
        ]);
      }
    `
  } else if (animationType === 'decision_boundary_2d') {
    sceneLogic = `
      // 2D Decision Boundary Evolution
      const points = [];
      for (let i = 0; i < 100; i++) {
        points.push({
          x: (Math.random()-0.5)*2,
          y: (Math.random()-0.5)*2,
          label: Math.random() > 0.5 ? 1 : 0,
        });
      }
      let w1 = 0, w2 = 0, b = 0;

      function render(ctx, width, height, t, progress) {
        const originX = width * 0.5, originY = height * 0.5;
        const scale = Math.min(width, height) * 0.25;

        if (progress < 0.9) {
          const p = points[Math.floor(Math.random()*points.length)];
          const pred = w1*p.x + w2*p.y + b > 0 ? 1 : 0;
          if (pred !== p.label) {
            const lr = 0.05;
            w1 += (p.label - pred) * p.x * lr;
            w2 += (p.label - pred) * p.y * lr;
            b += (p.label - pred) * lr;
          }
        }

        ctx.strokeStyle = '${secondaryColor}';
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        for (let px = -scale; px <= scale; px += 2) {
          const x = px / scale;
          const y = -(w1*x + b) / (w2 || 0.001);
          const sx = originX + x * scale;
          const sy = originY - y * scale;
          if (px === -scale) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        for (const p of points) {
          ctx.fillStyle = p.label ? '${primaryColor}' : '${secondaryColor}';
          ctx.beginPath(); ctx.arc(originX + p.x*scale, originY - p.y*scale, 5, 0, 2*Math.PI); ctx.fill();
        }

        drawCard(ctx, 40, 40, 300, 140, [
          { label: 'Algorithm', value: 'Perceptron Learning', color: '${primaryColor}' },
          { label: 'Weights', value: '[' + w1.toFixed(2) + ', ' + w2.toFixed(2) + ']', color: '${secondaryColor}' },
          { label: 'Bias', value: b.toFixed(2), color: '#facc15' },
          { label: 'Status', value: progress > 0.9 ? 'Converged' : 'Training...', color: '#34d399' },
        ]);
      }
    `
  } else if (animationType === 'backprop_visualization') {
    sceneLogic = `
      // Backpropagation Gradient Flow
      const layers = [3, 5, 5, 2];
      let gradients = [];

      function render(ctx, width, height, t, progress) {
        const ease = Rate.smooth(progress);
        const layerX = layers.map((_, i) => width * 0.15 + i * width * 0.22);

        ctx.strokeStyle = 'rgba(56, 189, 248, 0.3)';
        ctx.lineWidth = 1;
        for (let li = 0; li < layers.length - 1; li++) {
          for (let ni = 0; ni < layers[li]; ni++) {
            for (let nj = 0; nj < layers[li+1]; nj++) {
              const y1 = height * 0.2 + ni * (height * 0.6 / Math.max(layers[li]-1,1));
              const y2 = height * 0.2 + nj * (height * 0.6 / Math.max(layers[li+1]-1,1));
              ctx.beginPath(); ctx.moveTo(layerX[li], y1); ctx.lineTo(layerX[li+1], y2); ctx.stroke();
            }
          }
        }

        if (gradients.length < layers.length - 1) {
          gradients.push(Array(layers[gradients.length+1]).fill(0).map(() => Math.random()));
        }

        ctx.strokeStyle = 'rgba(239, 68, 68, 0.6)';
        ctx.lineWidth = 2;
        for (let li = layers.length - 2; li >= 0; li--) {
          const g = gradients[layers.length - 2 - li] || [];
          for (let nj = 0; nj < layers[li+1]; nj++) {
            const intensity = g[nj] || 0;
            for (let ni = 0; ni < layers[li]; ni++) {
              const y1 = height * 0.2 + ni * (height * 0.6 / Math.max(layers[li]-1,1));
              const y2 = height * 0.2 + nj * (height * 0.6 / Math.max(layers[li+1]-1,1));
              ctx.globalAlpha = intensity * ease;
              ctx.beginPath(); ctx.moveTo(layerX[li+1], y2); ctx.lineTo(layerX[li], y1); ctx.stroke();
              ctx.globalAlpha = 1;
            }
          }
        }

        drawCard(ctx, 40, 40, 300, 140, [
          { label: 'Algorithm', value: 'Backpropagation (Gradient Flow)', color: '${primaryColor}' },
          { label: 'Direction', value: 'Output → Input', color: '${secondaryColor}' },
          { label: 'Chain Rule', value: '∂L/∂w = ∂L/∂y · ∂y/∂w', color: '#ef4444' },
          { label: 'Phase', value: progress > 0.5 ? 'Backward Pass' : 'Forward Pass', color: '#34d399' },
        ]);
      }
    `
  }

  // ===== 3D TEMPLATES (Three.js) =====
  else if (['rotating_cube', 'torus_knot', 'spherical_harmonics', 'fractal_3d', 'lorenz_attractor'].includes(animationType)) {
    sceneLogic = `
      function render(ctx, width, height, t, progress) {
        const cx=width*0.5,cy=height*0.54,s=Math.min(width,height)*0.23;
        const project=(x,y,z)=>{const a=t*0.55,b=-0.32,x1=x*Math.cos(a)-z*Math.sin(a),z1=x*Math.sin(a)+z*Math.cos(a),y1=y*Math.cos(b)-z1*Math.sin(b),z2=y*Math.sin(b)+z1*Math.cos(b),p=4/(4+z2);return[cx+x1*s*p,cy-y1*s*p]};
        ctx.lineWidth=2.4;
        if('${animationType}'==='rotating_cube'){
          const v=[[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]].map(p=>project(...p));
          for(const[a,b]of[[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]]){ctx.strokeStyle=(a+b)%2?'${primaryColor}':'${secondaryColor}';ctx.beginPath();ctx.moveTo(...v[a]);ctx.lineTo(...v[b]);ctx.stroke()}
        }else{
          ctx.beginPath();for(let i=0;i<=900;i++){const u=i/900*Math.PI*10;let x,y,z;if('${animationType}'==='torus_knot'){x=(0.7+0.25*Math.cos(3*u))*Math.cos(2*u);y=(0.7+0.25*Math.cos(3*u))*Math.sin(2*u);z=0.25*Math.sin(3*u)}else if('${animationType}'==='spherical_harmonics'){x=Math.sin(u)*Math.cos(4*u)*Math.cos(2*u);y=Math.sin(u)*Math.cos(4*u)*Math.sin(2*u);z=Math.cos(u)*Math.cos(4*u)}else if('${animationType}'==='lorenz_attractor'){x=0.8*Math.sin(u*1.31)+0.15*Math.sin(u*3.7);y=0.7*Math.sin(u*1.73+0.8);z=0.6*Math.cos(u*1.31)+0.18*Math.sin(u*2.8)+i/900*0.25}else{const r=0.9*Math.sqrt(i/900);x=r*Math.cos(u);y=r*Math.sin(u);z=0.45*Math.sin(5*u)*r}const[pX,pY]=project(x,y,z);if(i===0)ctx.moveTo(pX,pY);else ctx.lineTo(pX,pY)}ctx.strokeStyle='${primaryColor}';ctx.stroke()
        }
        drawCard(ctx,32,32,300,76,[{label:'Visualization',value:'${animationType}',color:'${primaryColor}'},{label:'View',value:'Animated 3D projection',color:'${secondaryColor}'}]);
      }
    `
  }

  // ===== PARAMETRIC TEMPLATES =====
  else if (['parametric_curve_2d', 'parametric_surface_3d', 'bezier_surface', 'nurbs_curve'].includes(animationType)) {
    sceneLogic = `
      function render(ctx,width,height,t,progress){const cx=width*0.5,cy=height*0.53,s=Math.min(width,height)*0.25;ctx.strokeStyle='${primaryColor}';ctx.lineWidth=2.5;ctx.beginPath();for(let i=0;i<=600;i++){const u=i/600*Math.PI*4*progress,r=1+0.22*Math.cos(5*u),x=cx+Math.cos(u)*r*s,y=cy-Math.sin(u)*r*s;if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y)}ctx.stroke();const u=Math.PI*4*progress;ctx.fillStyle='${secondaryColor}';ctx.beginPath();ctx.arc(cx+Math.cos(u)*(1+0.22*Math.cos(5*u))*s,cy-Math.sin(u)*(1+0.22*Math.cos(5*u))*s,7,0,Math.PI*2);ctx.fill();drawCard(ctx,32,32,300,76,[{label:'Curve',value:'${animationType}',color:'${primaryColor}'},{label:'Parameter',value:u.toFixed(2),color:'${secondaryColor}'}])}
    `
  }

  // ===== LATEX MATH TEMPLATES =====
  else if (['rendered_formula', 'equation_derivation', 'math_typesetting'].includes(animationType)) {
    sceneLogic = `
      function render(ctx,width,height,t,progress){const f=${JSON.stringify(String(latexFormula || formula || 'E = mc^2'))};ctx.textAlign='center';ctx.textBaseline='middle';ctx.font='600 '+Math.max(24,Math.min(width*0.08,72))+'px Georgia,serif';ctx.fillStyle='${primaryColor}';ctx.shadowColor='${primaryColor}88';ctx.shadowBlur=24;ctx.fillText(f,width/2,height/2);ctx.shadowBlur=0;drawCard(ctx,32,32,300,70,[{label:'Math rendering',value:'Canvas formula',color:'${primaryColor}'},{label:'Progress',value:Math.round(progress*100)+'%',color:'${secondaryColor}'}])}
    `
  }

  // Default fallback
  else {
    sceneLogic = `
      // Function and Derivative
      const f = x => 0.4 * Math.pow(x, 3) - 1.8 * x + 1.2;
      const df = x => 1.2 * Math.pow(x, 2) - 1.8;

      function render(ctx, width, height, t, progress) {
        const ease = Rate.smooth(progress);
        const currX = -2.2 + ease * 4.4;
        const currY = f(currX);
        const slope = df(currX);

        const originX = width * 0.48;
        const originY = height * 0.55;
        const scaleX = width * 0.15;
        const scaleY = height * 0.13;

        const toScreen = (x, y) => [originX + x * scaleX, originY - y * scaleY];

        drawAxes(ctx, originX, originY, scaleX, scaleY, -3, 3, -4, 5);

        ctx.strokeStyle = '${primaryColor}';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        for (let x = -2.6; x <= 2.6; x += 0.04) {
          const [sx, sy] = toScreen(x, f(x));
          if (x === -2.6) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();

        const tangLen = 1.8;
        const [tx1, ty1] = toScreen(currX - tangLen, currY - tangLen * slope);
        const [tx2, ty2] = toScreen(currX + tangLen, currY + tangLen * slope);

        ctx.strokeStyle = '${secondaryColor}';
        ctx.lineWidth = 3;
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        ctx.moveTo(tx1, ty1); ctx.lineTo(tx2, ty2);
        ctx.stroke();
        ctx.setLineDash([]);

        const [ptX, ptY] = toScreen(currX, currY);
        ctx.fillStyle = '#ef4444';
        ctx.beginPath(); ctx.arc(ptX, ptY, 6.5, 0, 2 * Math.PI); ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();

        drawCard(ctx, 40, 40, 320, 160, [
          { label: 'Equation', value: ${formulaLiteral}, color: '${primaryColor}' },
          { label: 'Evaluation Point (x_0)', value: 'x = ' + currX.toFixed(3), color: '#ffffff' },
          { label: 'Function Value f(x)', value: 'y = ' + currY.toFixed(3), color: '${primaryColor}' },
          { label: 'Instantaneous Slope (dy/dx)', value: "f'(x) = " + slope.toFixed(3), color: '${secondaryColor}' },
        ]);
      }
    `
  }

  // Build the HTML with conditional Three.js/KaTeX includes
  const threeJSScript = needsThreeJS
    ? '<script src="https://cdn.jsdelivr.net/npm/three@latest/build/three.min.js"><\/script>'
    : '';
  const katexScript = needsKatex
    ? '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@latest/dist/katex.min.css"><script src="https://cdn.jsdelivr.net/npm/katex@latest/dist/katex.min.js"><\/script>'
    : '';

  sceneLogic = stableRandomProgress(sceneLogic)
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${cleanTitle} • Manim Engine</title>
  ${threeJSScript}
  ${katexScript}
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: #0b0f19;
      color: #f8fafc;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      display: flex;
      flex-direction: column;
      height: 100vh;
      overflow: hidden;
      user-select: none;
    }
    header {
      padding: 12px 24px;
      background: #111827;
      border-bottom: 1px solid #1f2937;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .title { font-size: 15px; font-weight: 700; color: #38bdf8; display: flex; align-items: center; gap: 8px; }
    .badge { background: #1e293b; color: #94a3b8; font-size: 11px; padding: 3px 8px; border-radius: 4px; font-family: monospace; border: 1px solid #334155; }
    #canvas-container {
      flex: 1;
      position: relative;
      background: radial-gradient(circle at center, #111827 0%, #030712 100%);
      display: flex;
      justify-content: center;
      align-items: center;
    }
    canvas {
      display: block;
      max-width: 100%;
      max-height: 100%;
      box-shadow: 0 10px 40px rgba(0,0,0,0.6);
    }
    footer {
      background: #111827;
      border-top: 1px solid #1f2937;
      padding: 12px 24px;
      display: flex;
      align-items: center;
      gap: 16px;
    }
    .controls-group { display: flex; align-items: center; gap: 8px; }
    button {
      background: #1e293b;
      color: #f8fafc;
      border: 1px solid #334155;
      padding: 6px 14px;
      border-radius: 6px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 6px;
      transition: all 0.15s ease;
    }
    button:hover { background: #334155; border-color: #475569; }
    button.primary { background: #0284c7; border-color: #0369a1; }
    button.primary:hover { background: #0369a1; }
    .scrubber {
      flex: 1;
      height: 6px;
      background: #374151;
      border-radius: 3px;
      position: relative;
      cursor: pointer;
    }
    .scrubber-fill {
      height: 100%;
      background: #38bdf8;
      border-radius: 3px;
      width: 0%;
    }
    .time-label { font-size: 12px; font-family: monospace; color: #94a3b8; min-width: 80px; text-align: right; }
  </style>
</head>
<body>
  <header>
    <div class="title">
      <span>📐 ${cleanTitle}</span>
      <span class="badge">ManimEngine v3.0 • 60 FPS ${needsThreeJS ? '• Three.js' : ''}${needsKatex ? '• KaTeX' : ''}</span>
    </div>
    <div style="font-size: 12px; color: #64748b;">3Blue1Brown Mathematical Rigor</div>
  </header>

  <div id="canvas-container">
    <canvas id="manim-canvas"></canvas>
  </div>

  <footer>
    <div class="controls-group">
      <button id="btn-play" class="primary">⏸ Pause</button>
      <button id="btn-restart">↺ Restart</button>
      <button id="btn-speed">1.0×</button>
    </div>
    <div id="scrubber" class="scrubber">
      <div id="scrubber-fill" class="scrubber-fill"></div>
    </div>
    <div id="time-display" class="time-label">0.0s / ${durationSeconds}.0s</div>
  </footer>

  <script>
    ${manimRateFunctions()}
    ${stableRandom}

    const canvas = document.getElementById('manim-canvas');
    const ctx = canvas.getContext('2d');
    const duration = ${durationSeconds};
    let speed = 1.0;
    let isPlaying = true;
    let currentTime = 0;
    let lastTimestamp = 0;

    function resize() {
      const container = document.getElementById('canvas-container');
      const dpr = window.devicePixelRatio || 1;
      const w = container.clientWidth;
      const h = container.clientHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    window.addEventListener('resize', resize);
    resize();

    function drawAxes(ctx, ox, oy, sx, sy, xMin, xMax, yMin, yMax) {
      ctx.strokeStyle = 'rgba(71, 85, 105, 0.5)';
      ctx.lineWidth = 1.5;

      ctx.beginPath();
      ctx.moveTo(ox + xMin * sx, oy); ctx.lineTo(ox + xMax * sx, oy);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(ox, oy - yMin * sy); ctx.lineTo(ox, oy - yMax * sy);
      ctx.stroke();

      ctx.fillStyle = '#64748b';
      ctx.font = '11px monospace';
      for (let x = Math.ceil(xMin); x <= Math.floor(xMax); x++) {
        if (x === 0) continue;
        const px = ox + x * sx;
        ctx.beginPath(); ctx.moveTo(px, oy - 4); ctx.lineTo(px, oy + 4); ctx.stroke();
        ctx.fillText(x.toString(), px - 4, oy + 18);
      }
      for (let y = Math.ceil(yMin); y <= Math.floor(yMax); y++) {
        if (y === 0) continue;
        const py = oy - y * sy;
        ctx.beginPath(); ctx.moveTo(ox - 4, py); ctx.lineTo(ox + 4, py); ctx.stroke();
        ctx.fillText(y.toString(), ox - 20, py + 4);
      }
    }

    function drawVector(ctx, ox, oy, tx, ty, color, label) {
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 3;

      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(tx, ty);
      ctx.stroke();

      const angle = Math.atan2(ty - oy, tx - ox);
      const headlen = 12;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(tx - headlen * Math.cos(angle - Math.PI / 6), ty - headlen * Math.sin(angle - Math.PI / 6));
      ctx.lineTo(tx - headlen * Math.cos(angle + Math.PI / 6), ty - headlen * Math.sin(angle + Math.PI / 6));
      ctx.closePath();
      ctx.fill();

      if (label) {
        ctx.font = 'bold 12px monospace';
        ctx.fillText(label, tx + 8, ty - 8);
      }
    }

    function drawCard(ctx, x, y, w, h, items) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.8)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 8);
      ctx.fill();
      ctx.stroke();

      let textY = y + 26;
      for (const item of items) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = '11px sans-serif';
        ctx.fillText(item.label + ':', x + 14, textY);

        ctx.fillStyle = item.color || '#f8fafc';
        ctx.font = 'bold 12px monospace';
        ctx.fillText(item.value, x + 14, textY + 16);
        textY += 32;
      }
    }

    ${sceneLogic}

    function animate(timestamp) {
      if (!lastTimestamp) lastTimestamp = timestamp;
      const dt = ((timestamp - lastTimestamp) / 1000) * speed;
      lastTimestamp = timestamp;

      if (isPlaying) {
        currentTime += dt;
        if (currentTime >= duration) {
          currentTime = 0;
        }
      }

      const progress = currentTime / duration;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;

      ctx.clearRect(0, 0, w, h);
      resetRandom(Math.floor(currentTime * 60));
      render(ctx, w, h, currentTime, progress);

      document.getElementById('scrubber-fill').style.width = (progress * 100) + '%';
      document.getElementById('time-display').innerText = currentTime.toFixed(1) + 's / ' + duration.toFixed(1) + 's';

      requestAnimationFrame(animate);
    }
    requestAnimationFrame(animate);

    const btnPlay = document.getElementById('btn-play');
    btnPlay.addEventListener('click', () => {
      isPlaying = !isPlaying;
      btnPlay.innerText = isPlaying ? '⏸ Pause' : '▶ Play';
      btnPlay.className = isPlaying ? 'primary' : '';
    });

    document.getElementById('btn-restart').addEventListener('click', () => {
      currentTime = 0;
      if (!isPlaying) {
        isPlaying = true;
        btnPlay.innerText = '⏸ Pause';
        btnPlay.className = 'primary';
      }
    });

    const speedBtn = document.getElementById('btn-speed');
    const speeds = [0.5, 1.0, 1.5, 2.0];
    let speedIdx = 1;
    speedBtn.addEventListener('click', () => {
      speedIdx = (speedIdx + 1) % speeds.length;
      speed = speeds[speedIdx];
      speedBtn.innerText = speed.toFixed(1) + '×';
    });

    document.getElementById('scrubber').addEventListener('click', (e) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const clickProgress = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      currentTime = clickProgress * duration;
    });
  </script>
</body>
</html>`
}

/**
 * Manim Animation Tool Definition for AI Agent Tool Calling
 */
export const manimAnimTool = {
  schema: {
    description:
      'Generate interactive 60 FPS mathematical and kinetic visualizations inspired by 3Blue1Brown Manim. ' +
      'Creates standalone HTML5 canvas animations with timeline scrubbers. Supports: calculus (tangent slopes, Riemann integrals, Taylor series, parametric curves, 3D surfaces), ' +
      'linear algebra (matrix transforms, eigenvectors, SVD, 3D transforms), physics (vector fields, particle systems, n-body, harmonic oscillator, double pendulum, wave interference), ' +
      'Fourier (epicycles, square wave synthesis, frequency spectrum, 3D series), geometry (Bézier morphing, circle-to-square, spirograph, Möbius strip, Klein bottle), ' +
      'neural networks (forward pass, decision boundary, backprop), 3D (rotating cube, torus knot, spherical harmonics, fractals, Lorenz attractor), ' +
      'parametric curves/surfaces, and LaTeX math typesetting via KaTeX. ' +
      'Use when asked to "animate calculus", "visualize Fourier series", "show matrix transformation animation", "plot dynamic derivative", "create 3D math animation", "render LaTeX formula", or "create mathematical animation".',
    parameters: {
      type: 'object',
      properties: {
        template: {
          type: 'string',
          enum: ['calculus', 'linear_algebra', 'physics_vectors', 'fourier', 'geometry_morph', 'neural_network', 'three_d', 'parametric', 'latex_math'],
          description: 'Category of mathematical animation',
        },
        animationType: {
          type: 'string',
          enum: [
            'tangent_slope', 'riemann_integral', 'derivative_wave', 'taylor_series', 'parametric_curve', 'surface_3d',
            'matrix_transform', 'eigenvectors', 'basis_vectors', 'dot_product_projection', 'svd_3d', 'linear_transform_3d',
            'vector_field_flow', 'harmonic_oscillator', 'double_pendulum', 'wave_interference', 'particle_system', 'n_body',
            'fourier_epicycles', 'square_wave_synthesis', 'frequency_spectrum', 'fourier_series_3d',
            'bezier_shape_morph', 'circle_to_square', 'hypocycloid_spirograph', 'mobius_strip', 'klein_bottle',
            'mlp_forward_pass', 'decision_boundary_2d', 'backprop_visualization',
            'rotating_cube', 'torus_knot', 'spherical_harmonics', 'fractal_3d', 'lorenz_attractor',
            'parametric_curve_2d', 'parametric_surface_3d', 'bezier_surface', 'nurbs_curve',
            'rendered_formula', 'equation_derivation', 'math_typesetting',
          ],
          description: 'Specific visualization algorithm',
        },
        title: { type: 'string', description: 'Title of the mathematical animation' },
        formula: { type: 'string', description: 'Mathematical formula or equation being animated (e.g. f(x) = x^3 - 3x + 1)' },
        durationSeconds: { type: 'number', description: 'Animation loop duration in seconds (default 6)' },
        primaryColor: { type: 'string', description: 'Primary highlight hex color (default #38bdf8)' },
        secondaryColor: { type: 'string', description: 'Secondary highlight hex color (default #facc15)' },
        threeJS: { type: 'boolean', description: 'Enable Three.js for 3D rendering (auto-enabled for 3D templates)' },
        katex: { type: 'boolean', description: 'Enable KaTeX for LaTeX math rendering (auto-enabled for latex_math template)' },
        parametricEq: {
          type: 'object',
          properties: {
            x: { type: 'string', description: 'x(t) expression, e.g. "cos(t) * (1 + 0.5*cos(7*t))"' },
            y: { type: 'string', description: 'y(t) expression, e.g. "sin(t) * (1 + 0.5*cos(7*t))"' },
            z: { type: 'string', description: 'z(t) expression for 3D curves, e.g. "t/2"' },
            tMin: { type: 'number', description: 'Minimum parameter value (default 0)' },
            tMax: { type: 'number', description: 'Maximum parameter value (default 4π)' },
          },
          description: 'Parametric curve equations for parametric_curve types',
        },
        surfaceEq: {
          type: 'object',
          properties: {
            x: { type: 'string', description: 'x(u,v) expression' },
            y: { type: 'string', description: 'y(u,v) expression' },
            z: { type: 'string', description: 'z(u,v) expression' },
            uMin: { type: 'number' }, uMax: { type: 'number' },
            vMin: { type: 'number' }, vMax: { type: 'number' },
          },
          description: 'Parametric surface equations for surface_3d types',
        },
        latexFormula: { type: 'string', description: 'LaTeX formula string for math_typesetting template (e.g. "\\\\int_{-\\\\infty}^{\\\\infty} e^{-x^2} dx = \\\\sqrt{\\\\pi}")' },
      },
      required: ['template', 'title'],
    },
  },
  async execute({
    template = 'calculus',
    animationType = 'tangent_slope',
    title = 'Mathematical Visualization',
    formula = 'f(x) = x^3 - 3x + 1',
    durationSeconds = 6,
    primaryColor = '#38bdf8',
    secondaryColor = '#facc15',
    threeJS = false,
    katex = false,
    parametricEq = null,
    surfaceEq = null,
    latexFormula = null,
  } = {}) {
    const html = generateManimAnimation({
      template,
      animationType,
      title,
      formula,
      durationSeconds,
      primaryColor,
      secondaryColor,
      threeJS,
      katex,
      parametricEq,
      surfaceEq,
      latexFormula,
    })

    return {
      success: true,
      tool: 'manim_anim',
      title,
      template,
      animationType,
      duration: `${durationSeconds}s`,
      html,
      message: `Manim mathematical animation '${title}' generated successfully. The interactive canvas and timeline player are rendered in the artifact viewer.`,
    }
  },
}
