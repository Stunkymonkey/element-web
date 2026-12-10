/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import path from "node:path";

import { getAsarPath } from "./asar.js";

export interface IconPathOptions {
    /** Use the monochrome (white) variant of the icon, intended for the tray. */
    monochrome?: boolean;
    /** Force a file format. Defaults to `ico` on Windows and `png` elsewhere. */
    format?: "png" | "ico";
}

export async function getIconPath({ monochrome = false, format }: IconPathOptions = {}): Promise<string> {
    const asarPath = await getAsarPath();

    const extension = format ?? (process.platform === "win32" ? "ico" : "png");
    const iconFile = `${monochrome ? "icon-monochrome" : "icon"}.${extension}`;
    return path.join(path.dirname(asarPath), "build", iconFile);
}

/**
 * Draws a square badge image over the bottom-right corner of a square base image.
 *
 * Both buffers hold raw 4-byte-per-pixel bitmap data with premultiplied alpha, as returned by
 * Electron's `NativeImage.toBitmap()`. The channel order does not matter as long as both use the same one.
 *
 * @param base - Bitmap of the base image, `baseSize` x `baseSize` pixels. It is not modified.
 * @param baseSize - Width and height of the base image.
 * @param badge - Bitmap of the badge image, `badgeSize` x `badgeSize` pixels.
 * @param badgeSize - Width and height of the badge image. Must not be larger than `baseSize`.
 * @returns A new bitmap of the same size as `base`.
 */
export function drawBadgeOnBitmap(base: Buffer, baseSize: number, badge: Buffer, badgeSize: number): Buffer {
    if (base.length !== baseSize * baseSize * 4 || badge.length !== badgeSize * badgeSize * 4) {
        throw new Error("Bitmap size does not match the given dimensions");
    }
    if (badgeSize > baseSize) {
        throw new Error("Badge must not be larger than the base image");
    }

    const result = Buffer.from(base);
    const offset = baseSize - badgeSize;
    for (let y = 0; y < badgeSize; y++) {
        for (let x = 0; x < badgeSize; x++) {
            const src = (y * badgeSize + x) * 4;
            const dst = ((y + offset) * baseSize + (x + offset)) * 4;
            // "Source over" blending. With premultiplied alpha the same formula applies to every channel.
            const remaining = 1 - badge[src + 3] / 255;
            for (let c = 0; c < 4; c++) {
                result[dst + c] = Math.round(badge[src + c] + result[dst + c] * remaining);
            }
        }
    }
    return result;
}
