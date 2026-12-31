import { encode } from "blurhash";

const COMPONENTS_X = 4;
const COMPONENTS_Y = 3;
const BASE83 =
	"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~";

const LINEAR = Float64Array.from({ length: 256 }, (_, channel) => {
	const value = channel / 255;
	return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
});

function toSrgb(value: number): number {
	const linear = Math.min(1, Math.max(0, value));
	const srgb = linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
	return Math.floor(srgb * 255 + 0.5);
}

function quantize(value: number): number {
	const signedRoot = Math.sign(value) * Math.sqrt(Math.abs(value));
	return Math.min(18, Math.max(0, Math.floor(signedRoot * 9 + 9.5)));
}

function base83(value: number, digits: number): string {
	let result = "";
	for (let place = 83 ** (digits - 1); place >= 1; place /= 83) {
		result += BASE83[Math.floor(value / place) % 83];
	}
	return result;
}

function cosines(size: number, components: number): Float64Array {
	const values = new Float64Array(size * components);
	for (let i = 0; i < components; i++) {
		for (let x = 0; x < size; x++) {
			values[i * size + x] = Math.cos((Math.PI * i * x) / size);
		}
	}
	return values;
}

/** Encode the fixed 4 × 3 BlurHash used for media placeholders. */
export function encodePlaceholderBlurhash(
	pixels: Uint8ClampedArray,
	width: number,
	height: number,
): string {
	// Only the width is bounded by downsampling. Avoid a large cosine table for tall images.
	if (height > 256) {
		return encode(pixels, width, height, COMPONENTS_X, COMPONENTS_Y);
	}

	const horizontal = cosines(width, COMPONENTS_X);
	const vertical = cosines(height, COMPONENTS_Y);
	const factors = new Float64Array(COMPONENTS_X * COMPONENTS_Y * 3);
	const scale = 1 / (width * height);
	let offset = 0;
	for (let j = 0; j < COMPONENTS_Y; j++) {
		for (let i = 0; i < COMPONENTS_X; i++) {
			const normalization = i === 0 && j === 0 ? 1 : 2;
			let red = 0;
			let green = 0;
			let blue = 0;
			// Accumulating in column order preserves the encoder's rounding at quantization boundaries.
			for (let x = 0; x < width; x++) {
				const basisX = normalization * horizontal[i * width + x];
				for (let y = 0; y < height; y++) {
					const weight = basisX * vertical[j * height + y];
					const pixel = (y * width + x) * 4;
					red += weight * LINEAR[pixels[pixel]];
					green += weight * LINEAR[pixels[pixel + 1]];
					blue += weight * LINEAR[pixels[pixel + 2]];
				}
			}
			factors[offset++] = red * scale;
			factors[offset++] = green * scale;
			factors[offset++] = blue * scale;
		}
	}

	// blurhash 2.x uses the largest signed AC component to set the shared scale.
	const maximum = Math.max(...factors.subarray(3));
	const quantizedMax = Math.max(0, Math.min(82, Math.floor(maximum * 166 - 0.5)));
	const acScale = (quantizedMax + 1) / 166;
	const size = COMPONENTS_X - 1 + (COMPONENTS_Y - 1) * 9;
	const dc = (toSrgb(factors[0]) << 16) | (toSrgb(factors[1]) << 8) | toSrgb(factors[2]);
	let hash = BASE83[size] + BASE83[quantizedMax] + base83(dc, 4);
	for (let k = 3; k < factors.length; k += 3) {
		const r = quantize(factors[k] / acScale);
		const g = quantize(factors[k + 1] / acScale);
		const b = quantize(factors[k + 2] / acScale);
		hash += base83((r * 19 + g) * 19 + b, 2);
	}
	return hash;
}
