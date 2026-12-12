/**
 * The A-Coder A for the CLI welcome banner, sampled from the desktop mark into
 * a 32-column, 13-row half-block mask. `#` is an opaque pixel; the banner pairs
 * two mask rows per terminal row (upper/lower half block) and tints them from
 * the live accent, so it follows the active theme.
 */
export const A_LOGO_MASK: readonly string[] = [
	"               ##               ",
	"               ##               ",
	"              ####              ",
	"              ####              ",
	"             ######             ",
	"             ######             ",
	"            ########            ",
	"            ###  ###            ",
	"           ####  ####           ",
	"           ####  ####           ",
	"          #####  #####          ",
	"          ####    ####          ",
	"         #####    #####         ",
	"         #####    #####         ",
	"        ######    ######        ",
	"        #####      #####        ",
	"       ######      ######       ",
	"       ##################       ",
	"      ####################      ",
	"      ####################      ",
	"     #####            ####      ",
	"     ####             #####     ",
	"    #####     ####     ####     ",
	"    #####     ####     #####    ",
	"    ####     ######     ####    ",
	"   #####     ######     #####   ",
];
