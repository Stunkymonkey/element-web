/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { expect, describe, it, beforeEach, vi } from "vitest";
import { fs as memfs, vol } from "memfs";

import { drawBadgeOnBitmap, getIconPath } from "./icon.js";
import { fileURLToPath } from "node:url";

vi.mock("node:fs/promises", () => ({ default: memfs.promises }));

beforeEach(() => {
    // Reset the state of the in-memory fs
    vol.reset();
});

describe("getIconPath", () => {
    beforeEach(() => {
        vol.fromJSON(
            {
                "build/icon.png": "png",
                "build/icon.ico": "ico",
            },
            fileURLToPath(import.meta.resolve("../webapp")),
        );
    });

    it("should use .ico on Windows", async () => {
        vi.spyOn(process, "platform", "get").mockReturnValue("win32");
        await expect(getIconPath()).resolves.toEqual(fileURLToPath(import.meta.resolve("../build/icon.ico")));
    });
    it("should use .png on macOS", async () => {
        vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
        await expect(getIconPath()).resolves.toEqual(fileURLToPath(import.meta.resolve("../build/icon.png")));
    });
    it("should use .png on Linux", async () => {
        vi.spyOn(process, "platform", "get").mockReturnValue("linux");
        await expect(getIconPath()).resolves.toEqual(fileURLToPath(import.meta.resolve("../build/icon.png")));
    });
    it("should return the monochrome icon", async () => {
        vi.spyOn(process, "platform", "get").mockReturnValue("linux");
        await expect(getIconPath({ monochrome: true })).resolves.toEqual(
            fileURLToPath(import.meta.resolve("../build/icon-monochrome.png")),
        );
    });
    it("should allow forcing the format", async () => {
        vi.spyOn(process, "platform", "get").mockReturnValue("win32");
        await expect(getIconPath({ monochrome: true, format: "png" })).resolves.toEqual(
            fileURLToPath(import.meta.resolve("../build/icon-monochrome.png")),
        );
    });
});

describe("drawBadgeOnBitmap", () => {
    /** Creates a square bitmap filled with one premultiplied pixel value. */
    function bitmap(size: number, pixel: [number, number, number, number]): Buffer {
        const buffer = Buffer.alloc(size * size * 4);
        for (let i = 0; i < size * size; i++) buffer.set(pixel, i * 4);
        return buffer;
    }
    function pixelAt(buffer: Buffer, size: number, x: number, y: number): number[] {
        const i = (y * size + x) * 4;
        return [...buffer.subarray(i, i + 4)];
    }

    const white: [number, number, number, number] = [255, 255, 255, 255];
    const red: [number, number, number, number] = [0, 0, 221, 255]; // BGRA

    it("draws an opaque badge over the bottom-right corner", () => {
        const result = drawBadgeOnBitmap(bitmap(4, white), 4, bitmap(2, red), 2);
        expect(pixelAt(result, 4, 3, 3)).toEqual(red);
        expect(pixelAt(result, 4, 2, 2)).toEqual(red);
        // Outside of the badge area the base is unchanged
        expect(pixelAt(result, 4, 1, 1)).toEqual(white);
        expect(pixelAt(result, 4, 3, 1)).toEqual(white);
        expect(pixelAt(result, 4, 1, 3)).toEqual(white);
    });

    it("keeps the base where the badge is transparent", () => {
        const result = drawBadgeOnBitmap(bitmap(4, white), 4, bitmap(2, [0, 0, 0, 0]), 2);
        expect(result).toEqual(bitmap(4, white));
    });

    it("blends semi-transparent badge pixels", () => {
        // Half transparent red, premultiplied
        const result = drawBadgeOnBitmap(bitmap(2, white), 2, bitmap(1, [0, 0, 128, 128]), 1);
        expect(pixelAt(result, 2, 1, 1)).toEqual([127, 127, 255, 255]);
    });

    it("draws on a transparent base", () => {
        const result = drawBadgeOnBitmap(bitmap(2, [0, 0, 0, 0]), 2, bitmap(1, red), 1);
        expect(pixelAt(result, 2, 1, 1)).toEqual(red);
        expect(pixelAt(result, 2, 0, 0)).toEqual([0, 0, 0, 0]);
    });

    it("does not modify the base", () => {
        const base = bitmap(2, white);
        drawBadgeOnBitmap(base, 2, bitmap(1, red), 1);
        expect(base).toEqual(bitmap(2, white));
    });

    it("rejects bitmaps that do not match their size", () => {
        expect(() => drawBadgeOnBitmap(Buffer.alloc(3), 2, bitmap(1, red), 1)).toThrow();
        expect(() => drawBadgeOnBitmap(bitmap(2, white), 2, Buffer.alloc(3), 1)).toThrow();
    });

    it("rejects a badge larger than the base", () => {
        expect(() => drawBadgeOnBitmap(bitmap(1, white), 1, bitmap(2, red), 2)).toThrow();
    });
});
