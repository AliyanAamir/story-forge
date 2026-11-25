// Fonts the motion kit can load (template/src/kit/fonts.ts, generated from this list by scripts/gen-fonts.mjs;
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
export const FONT_GUIDE = Object.entries(FONT_GROUPS).map(([g, f]) => `- ${g}: ${f.join(', ')}`).join('\n');

// every font an agent may use: the curated list plus the user's own
export const allFonts = (user = []) => [...FONTS, ...user.filter((u) => !FONTS.includes(u))];
