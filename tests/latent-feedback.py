"""CPU-only experiment on synthetic sensor fields. Only NumPy is needed.
Fit a 12 -> 4 channel PCA encoder and a stationary Gaussian spectral prior.
Sample via 20 deterministic reverse noise steps with the production bridge.
No images, network, real user data, model downloads or credentials.
"""
from pathlib import Path
import json
import runpy
import numpy as np

bridge = runpy.run_path(str(Path(__file__).resolve().parents[1] /
    "package/project/.opencode/plugins/astra-auto/latent.py"))
N = 12
STEPS = bridge["STEPS"]
SRC = (..., slice(0, N), slice(0, N))
DST = (..., slice(24, 24 + N), slice(24, 24 + N))


class State(np.ndarray):
    """Provide the three tensor methods used by the actual callback."""
    def flip(self, dim):
        return np.flip(self, dim)

    def clone(self):
        return self.copy()

    def lerp(self, other, weight):
        return self + weight * (other - self)


def fit():
    train = np.random.default_rng(411)
    z = train.normal(size=(192, 4, N, N))
    for _ in range(3):
        z = (z + sum(np.roll(z, d, axis=a) for d in (-1, 1)
                     for a in (-1, -2))) / 5
    fields = np.einsum("ic,nchw->nihw", train.normal(size=(12, 4)), z)
    fields += 0.02 * train.normal(size=fields.shape)
    data = fields.transpose(0, 2, 3, 1).reshape(-1, 12)
    _, vectors = np.linalg.eigh(np.cov(data.T))
    basis = vectors[:, -4:]
    latent = np.einsum("nihw,ic->nchw", fields, basis)
    power = (abs(np.fft.fft2(latent, norm="ortho")) ** 2).mean(axis=0)
    # Learn the noiseless prior on each frequency. The predictor of the
    # clean component for z_t = sqrt(a)*x + sqrt(1-a)*noise is linear.
    factors = []
    levels = np.sin(np.linspace(0, np.pi / 2, STEPS + 1)) ** 2
    for a, b in zip(levels, levels[1:]):
        factors.append((np.sqrt(a*b)*power + np.sqrt((1-a)*(1-b))) /
                       (a*power + (1-a)))
    return basis, factors


basis, factors = fit()


def generate(seed, plan=None):
    state = np.random.default_rng(seed).normal(size=(1, 4, 64, 64)).view(State)
    applied = []
    callback = bridge["callback"]([plan], applied) if plan else None
    for step, factor in enumerate(factors):
        for region in (SRC, DST):
            state[region] = np.fft.ifft2(np.fft.fft2(state[region])*factor).real
        if callback:
            old = state.copy()
            state = callback(None, step, None, {"latents": state})["latents"]
            if step + 1 == plan[1]:
                old[DST] = state[DST]
            assert np.array_equal(old, state), "write outside destination or off schedule"
    assert applied == ([plan[1]] if plan else [])
    return tuple(np.einsum("ic,nchw->nihw", basis, state[r]) for r in (SRC, DST))


def similarity(a, b):
    return float((a*b).sum()/np.sqrt((a*a).sum()*(b*b).sum()))


def measure(kind, step, amount, seeds):
    values = []
    for seed in seeds:
        src, dst = baselines[seed]
        target = src if kind == "copy" else np.flip(src, -1 if kind == "mirror" else -2)
        source, result = generate(seed, [kind, step, 0, 0, N, N, 24, 24, amount])
        assert np.array_equal(source, src)
        values.append([similarity(target, dst), similarity(target, result), similarity(dst, result)])
    return np.mean(values, axis=0)


if __name__ == "__main__":
    calibration = range(16, 22)
    holdout = range(200, 224)
    baselines = {i: generate(i) for i in [*calibration, *holdout]}
    report = []
    for op in ("copy", "mirror", "reflect"):
        # Balance correspondence to the instruction and retention of
        # destination detail. Select on calibration seeds only.
        scores = []
        for step in (2, 8, 14):
            for amount in (20, 35, 50, 65):
                _, match, retained = measure(op, step, amount, calibration)
                scores.append((min(match, retained), step, amount))
        _, step, amount = max(scores)
        before, after, retained = measure(op, step, amount, holdout)
        assert after > before + 0.35 and retained > 0.45
        report.append(dict(operation=op, step=step, percent=amount,
                           before=round(before, 4), after=round(after, 4),
                           retained=round(retained, 4)))
    print(json.dumps(dict(dataset="synthetic", holdout=len(holdout), results=report)))
