// Fonts the motion kit can load (assets/fonts, downloaded from this list by scripts/gen-fonts.mjs;
// a test keeps them in step). Grouped by personality so the Director picks type by the mood of the video,
// not by habit. User-added fonts (Space → Fonts) are appended at runtime.
export const FONT_GROUPS = {
  'Condensed impact (hooks, big statements, sport, hype)': ['Anton', 'Bebas Neue', 'League Gothic', 'Oswald', 'Teko', 'Barlow Condensed', 'Saira Condensed', 'Archivo Narrow', 'Archivo Black'],
  'Expressive display (brand titles, music, fashion)': ['Syne', 'Unbounded', 'Dela Gothic One', 'Climate Crisis', 'Bungee', 'Rubik Mono One', 'Monoton', 'Righteous', 'Gasoek One', 'Tilt Warp', 'Honk'],
  'Fun, chunky and retro (playful, food, kids, memes)': ['Bowlby One', 'Titan One', 'Luckiest Guy', 'Bangers', 'Chewy', 'Lilita One', 'Shrikhand', 'Bagel Fat One', 'Coiny', 'DynaPuff', 'Fredoka', 'Boogaloo', 'Knewave', 'Changa One'],
  'Hand-drawn and marker (street, notes, annotations, creator vibe)': ['Permanent Marker', 'Rock Salt', 'Caveat', 'Kalam', 'Gochi Hand', 'Reenie Beanie', 'Finger Paint', 'Gaegu', 'Sedgwick Ave'],
  'Script (lifestyle, beauty, nostalgia)': ['Pacifico', 'Lobster', 'Marck Script'],
  'Serif and editorial (luxury, story, documentary, quotes)': ['Instrument Serif', 'DM Serif Display', 'Fraunces', 'Young Serif', 'Playfair Display', 'Gloock', 'Abril Fatface', 'Bodoni Moda', 'Italiana', 'Cinzel', 'Alfa Slab One', 'Zilla Slab'],
  'Grotesk (modern, startup, clean but with character)': ['Bricolage Grotesque', 'Familjen Grotesk', 'Schibsted Grotesk', 'Space Grotesk', 'Hanken Grotesk', 'Epilogue', 'Syncopate', 'Kanit', 'Changa'],
  'Clean sans (body text, small labels)': ['Inter', 'Inter Tight', 'Manrope', 'Plus Jakarta Sans', 'Sora', 'DM Sans', 'Outfit', 'Montserrat', 'Poppins', 'Archivo', 'Rubik', 'Nunito', 'Lexend', 'Figtree', 'Geist', 'Onest', 'Urbanist'],
  'Tech, mono and pixel (code, gaming, retro-computer, glitch)': ['JetBrains Mono', 'Space Mono', 'Geist Mono', 'Courier Prime', 'Special Elite', 'Orbitron', 'Michroma', 'Black Ops One', 'Press Start 2P', 'Silkscreen', 'VT323', 'Sixtyfour', 'Workbench', 'Rubik Glitch', 'Rubik Dirt', 'Rubik 80s Fade'],
};
export const FONTS = Object.values(FONT_GROUPS).flat();
// for prompts: every group with its fonts on one line
// Pairings that are known to work: [display, body, what it is for]. The body face also sets the one contrasting
// accent word or line, so a video has two voices, never one font shouting everything.
// families that also ship their italic cut: the serif italic is the accent word in captions (Taste Base: most of
// the saved reels set one word of a clean sans line in an italic serif)
export const ITALICS = ['Instrument Serif', 'Playfair Display', 'Fraunces', 'Inter Tight', 'DM Sans'];
export const FONT_PAIRS = [
  ['Inter Tight', 'Instrument Serif', 'the creator look of the Taste Base: a clean neutral sans, small and tight, with the key word in italic serif'],
  ['Bricolage Grotesque', 'Instrument Serif', 'modern creator, startup, talking head: heavy tight grotesk, serif for the quiet line'],
  ['Instrument Serif', 'Hanken Grotesk', 'editorial, story, quotes: large calm serif, small grotesk labels'],
  ['Fraunces', 'Familjen Grotesk', 'warm, personal, food, lifestyle'],
  ['Gloock', 'Schibsted Grotesk', 'luxury, fashion, product'],
  ['Syne', 'DM Sans', 'brand, music, design'],
  ['Unbounded', 'Manrope', 'tech, launch, bold product'],
  ['League Gothic', 'Space Grotesk', 'hype, sport, countdown: tall condensed, technical small type'],
  ['Bebas Neue', 'Bricolage Grotesque', 'trailer, documentary titles'],
  ['Anton', 'Instrument Serif', 'loud hook with one elegant counter-line'],
  ['Dela Gothic One', 'Familjen Grotesk', 'street, pop, meme with taste'],
];
export const TYPE_RULES = `Type rules: two families per video (a pairing below or your own display + body), the display face for the few big words, the body face for everything else and for the one contrasting accent line. Three sizes at most: hero, support, label. Grotesk and serif headlines are set tight (letter-spacing -0.02em to -0.04em) in sentence case or caps by intent, never everything in caps; wide spacing only on small caps labels. Condensed impact faces (Anton, Bebas Neue, League Gothic) are for one hook, not the whole video. What the saved reels do, and the default unless the brief says otherwise: type is small and calm most of the time (a neutral sans such as Inter Tight at weight 500-700, sentence case, white, near the speaker's head or upper left, rarely the bottom third), and it changes voice per word: the key word goes into an italic serif (Instrument Serif italic) or gets size and weight while the connector words stay small and light italic above it; a mono face (JetBrains Mono, Geist Mono) only for interface labels and numbers; one condensed caps line (Anton, Bebas Neue) for the hook. One colour for emphasis. Avoid the all-caps yellow-stroke caption look.`;
export const FONT_GUIDE = `${Object.entries(FONT_GROUPS).map(([g, f]) => `- ${g}: ${f.join(', ')}`).join('\n')}
Pairings that work (display + body):
${FONT_PAIRS.map(([d, b, use]) => `- ${d} + ${b}: ${use}`).join('\n')}
${TYPE_RULES}`;

// every font an agent may use: the curated list plus the user's own
export const allFonts = (user = []) => [...FONTS, ...user.filter((u) => !FONTS.includes(u))];
