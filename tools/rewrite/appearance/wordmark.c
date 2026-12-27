/*
 * Offline, optional source for the inline wordmark in shell/Brand.svelte.
 * Rebuild from web/ with the bundled Anybody face, SIL OFL 1.1.
 *   target=$(mktemp -d)
 *   cc ../tools/rewrite/appearance/wordmark.c $(pkg-config --cflags --libs freetype2) -o "$target/letters"
 *   "$target/letters" src/art/anybody.woff2
 * Output is only the eight letters as a single vector. No font generation,
 * third-party downloads, browser processing or build-time dependency.
 */
#include <stdio.h>
#include <ft2build.h>
#include FT_FREETYPE_H
#include FT_MULTIPLE_MASTERS_H
#include FT_OUTLINE_H

static int x, closed;

static void point(const FT_Vector *p) {
    printf("%ld %ld", p->x + x, 1560 - p->y);
}
static int moveTo(const FT_Vector *to, void *unused) {
    if (!closed) putchar('Z');
    putchar('M'); point(to);
    closed = 0;
    return 0;
}
static int lineTo(const FT_Vector *to, void *unused) {
    putchar('L'); point(to);
    return 0;
}
static int quadTo(const FT_Vector *a, const FT_Vector *to, void *unused) {
    putchar('Q'); point(a); putchar(' '); point(to);
    return 0;
}
static int cubicTo(const FT_Vector *a, const FT_Vector *b, const FT_Vector *to, void *unused) {
    putchar('C'); point(a); putchar(' '); point(b); putchar(' '); point(to);
    return 0;
}

int main(int argc, char **argv) {
    FT_Library lib;
    FT_Face face;
    FT_MM_Var *design;
    if (argc != 2 || FT_Init_FreeType(&lib) || FT_New_Face(lib, argv[1], 0, &face) ||
        face->units_per_EM != 2000 || FT_Get_MM_Var(face, &design) || design->num_axis != 2) return 1;
    FT_Fixed coords[2];
    for (unsigned i = 0; i < 2; i++) {
        coords[i] = design->axis[i].tag == FT_MAKE_TAG('w','g','h','t') ? 820 * 65536 : design->axis[i].def;
    }
    if (FT_Set_Var_Design_Coordinates(face, 2, coords)) return 1;
    /* HarfBuzz advances at 820 weight including GPOS and -0.055em tracking.
       CSS em is 2000 units. Round the cumulative offset, not each delta. */
    const int offsets[] = {0, 1417, 2674, 3667, 4963, 6234, 6758, 8033};
    const FT_Outline_Funcs funcs = {moveTo, lineTo, quadTo, cubicTo, 0, 0};
    for (unsigned i = 0; i < 8; ++i) {
        x = offsets[i];
        closed = 1;
        if (FT_Load_Char(face, "Astering"[i], FT_LOAD_NO_SCALE | FT_LOAD_NO_HINTING) ||
            FT_Outline_Decompose(&face->glyph->outline, &funcs, NULL)) return 1;
        putchar('Z');
    }
    putchar('\n');
    FT_Done_MM_Var(lib, design);
    FT_Done_Face(face);
    FT_Done_FreeType(lib);
    return 0;
}
