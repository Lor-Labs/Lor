import { FACE_COLORS, FACES, isFaceColor, leastWornColor } from "./faces"

// The bestiary: the creatures a channel's agent can be, with their names
// (reference/always-on-agents.md, decisions 33 and 39). The app draws them
// as the simple faces in ./faces; the pixel art here is the earlier
// detailed set, kept in case it comes back. 24x24 frames, one character
// per pixel indexing the creature's palette, "." transparent. `closed` is the
// same creature with its eyes shut, for blinking and sleeping.

export type CreatureId =
  | "lor"
  | "dragon"
  | "alien"
  | "owl"
  | "skeleton"
  | "ghost"
  | "slime"
  | "fox"
  | "myconid"
  | "automaton"
  | "kraken"

export type Creature = {
  id: CreatureId
  label: string
  // What a prompt calls it ("a little guy") where the label is a name.
  noun?: string
  // Default names, one picked per agent until the team names it.
  names: readonly string[]
  palette: readonly string[]
  open: readonly string[]
  closed: readonly string[]
}

export type CreatureState = "asleep" | "idle" | "working" | "needs_you"

export const SPRITE_SIZE = 24
const PIXEL_KEYS =
  "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"

export const CREATURES: readonly Creature[] = [
  // Lor's own: the little guy in the logo, a plain block with two eyes
  // (LOR-179). First, since a new agent starts as one.
  {
    id: "lor",
    label: "Lor",
    noun: "guy",
    names: ["Rune", "Fable", "Saga", "Glyph", "Tome", "Verse"],
    palette: ["#8e5bff", "#16161a"],
    open: [
      "........................",
      "........................",
      "........................",
      "........................",
      "......000000000000......",
      ".....00000000000000.....",
      "....0000000000000000....",
      "....0000000000000000....",
      "....0000000000000000....",
      "....0000011000110000....",
      "....0000011000110000....",
      "....0000011000110000....",
      "....0000011000110000....",
      "....0000000000000000....",
      "....0000000000000000....",
      "....0000000000000000....",
      "....0000000000000000....",
      "....0000000000000000....",
      ".....00000000000000.....",
      "......000000000000......",
      "........................",
      "........................",
      "........................",
      "........................",
    ],
    closed: [
      "........................",
      "........................",
      "........................",
      "........................",
      "......000000000000......",
      ".....00000000000000.....",
      "....0000000000000000....",
      "....0000000000000000....",
      "....0000000000000000....",
      "....0000000000000000....",
      "....0000000000000000....",
      "....0000011000110000....",
      "....0000000000000000....",
      "....0000000000000000....",
      "....0000000000000000....",
      "....0000000000000000....",
      "....0000000000000000....",
      "....0000000000000000....",
      ".....00000000000000.....",
      "......000000000000......",
      "........................",
      "........................",
      "........................",
      "........................",
    ],
  },
  {
    id: "dragon",
    label: "Dragon",
    names: ["Ember", "Cinder", "Scorch"],
    palette: [
      "#2b2014",
      "#e4d1ab",
      "#3b1606",
      "#c7af88",
      "#10291b",
      "#f5b058",
      "#a3df7b",
      "#e88a33",
      "#62bf67",
      "#a08a68",
      "#3d9d56",
      "#2a7446",
      "#ffffff",
      "#1b1424",
      "#0f3a2c",
      "#bd5f20",
      "#0b241c",
      "#69c08f",
      "#3f9f73",
      "#f7e2a8",
      "#edcb86",
      "#1d5236",
      "#29805f",
      "#d4ab68",
      "#1b5c4a",
      "#fbf1d8",
    ],
    open: [
      "....0..............0....",
      "...010.....22.....030...",
      "....0100.425524.0010....",
      "....0333067777841110....",
      "....0396688888888390....",
      ".....068888888a8880.....",
      "....468aa88aaaaaaaa4....",
      ".222588a448aab44aab5222.",
      "2555788acd8aabcd8ab57772",
      "4e77788add8aaadd8ab77fe4",
      "ghief8aaajkkkkk8aab7iee4",
      "giiiiaaakklkklkkabbimeig",
      "giimmmbakkkkkkknbbiimemg",
      "gmmmmmm4bnnnnnnb4iimmmmg",
      ".ggmmmogbbbblbbb4immo5g.",
      "..gogmo688ann888ammgo572",
      "...ggmo888knnn8aamogg772",
      ".....g688kknkjjaabg277f2",
      ".....488akknnnjaab448a2.",
      "......48aknnkjjaa44884..",
      "......4aaannnnaaaaaab4..",
      ".....48aabbkk8abbbb44...",
      ".....4apbpbbbbbpbp4.....",
      "......444444444444......",
    ],
    closed: [
      "....0..............0....",
      "...010.....22.....030...",
      "....0100.425524.0010....",
      "....0333067777841110....",
      "....0396688888888390....",
      ".....06888888aaa880.....",
      "....468aaa8aaaaaaaa4....",
      ".222588a44aaab44aab5222.",
      "2555788daadaadaadab57772",
      "4e777888dd8aaadd8ab77fe4",
      "ghief8aa8jjkkkk88ab7iee4",
      "giiiiaaakklkklkkbbbimeig",
      "giimmmbakkkkkkknbbiimemg",
      "gmmmmmm4bnnnnnnb4iimmmmg",
      ".ggmmmogbbbblbbb4immo5g.",
      "..gogmo688ann888ammgo572",
      "...ggmo888knnn8aamogg772",
      ".....g688kknkjjaabg277f2",
      ".....488akknnnjaab448a2.",
      "......48aknnkjjaa44884..",
      "......4aaannnnaaaaaab4..",
      ".....48aabbkk8abbbb44...",
      ".....4apbpbbbbbpbp4.....",
      "......444444444444......",
    ],
  },
  {
    id: "alien",
    // The griffin until 2026-11-22: the pixel art below, unused since the
    // simple faces (decision 39), is still the griffin's.
    label: "Alien",
    names: ["Zorp", "Blip", "Orbit"],
    palette: [
      "#2b2620",
      "#1a1108",
      "#ffffff",
      "#dcd7cf",
      "#b88b52",
      "#986b38",
      "#ece9e3",
      "#775027",
      "#57391c",
      "#2b1c0e",
      "#c4beb5",
      "#5a5248",
      "#120a06",
      "#e2a830",
      "#8a5a10",
      "#ddb067",
      "#c48f45",
      "#a5702e",
      "#80521f",
      "#24160a",
      "#e2c04a",
    ],
    open: [
      "........0......0........",
      ".11....0200000030....11.",
      "1451...0666666630...1571",
      "15551..0066666300..15571",
      "15551.026663333330.15781",
      "097571066333333330155790",
      "1597710333333aaaa0157971",
      "15797713bbaaaabba0457971",
      "155957732cadda2c34577971",
      "17755773ccddddcc3557781.",
      ".197777833dddd634577890.",
      ".1597778333dde335578971.",
      ".15597888000e0055779781.",
      "..15578fg266663gg77781..",
      "..17778gg666333gh77881..",
      "...1788gg63333agh7881...",
      "....188ggi333aigh781....",
      ".....1gghh33aaghh11.....",
      "......jghhiaaighhj......",
      "......jghhhiiihhij......",
      "......jhhhhhhhhhij......",
      "......jhiiiiiiiiij......",
      ".......jkkjjjjkkj.......",
      "........00....00........",
    ],
    closed: [
      "........0......0........",
      ".11....0200000030....11.",
      "1451...0666666630...1571",
      "15551..0066666300..15571",
      "15551.026633333330.15781",
      "0975710336333333a0155790",
      "1597710333333aaaa0157971",
      "15797713bbaaaabba0457971",
      "1559577b33bddb33b4577971",
      "17755776bbddddbb3557781.",
      ".197777863dddd634577890.",
      ".1597778333dde335578971.",
      ".15597888000e0055779781.",
      "..15578fg266663gg77781..",
      "..17778gg666333gh77881..",
      "...1788gg63333agh7881...",
      "....188ggi333aigh781....",
      ".....1gghh33aaghh11.....",
      "......jghhiaaighhj......",
      "......jghhhiiihhij......",
      "......jhhhhhhhhhij......",
      "......jhiiiiiiiiij......",
      ".......jkkjjjjkkj.......",
      "........00....00........",
    ],
  },
  {
    id: "owl",
    label: "Owl",
    names: ["Quill", "Hollis", "Sage"],
    palette: [
      "#24140c",
      "#b37a4c",
      "#8f5a35",
      "#6b3f26",
      "#d39f6a",
      "#eedcba",
      "#f7ecd4",
      "#f2b33d",
      "#ffffff",
      "#1b1424",
      "#1c0f08",
      "#93603c",
      "#b47e52",
      "#e8913a",
      "#d8bf98",
      "#b8641f",
      "#74462b",
      "#ecd7ad",
      "#dcbf8f",
      "#54321f",
      "#c09a6a",
      "#4a2c1c",
    ],
    open: [
      "...0....................",
      "..0100............00....",
      "...0110..........0110...",
      "...01220........01120...",
      "...022330000000012220...",
      "...023001444111100230...",
      "....0005561112556000....",
      ".....06000622600060.....",
      "....0657776665777650....",
      "....0657896555789650....",
      "...ab65799555579955ca...",
      "..acb555765dd55765ebba..",
      ".acbbbee55edf5eeeecbbga.",
      ".abbbgg11hihhhi22cbbgga.",
      ".abbggg1hiiiiiii3bbggga.",
      ".abgggjhiiiiiiiikbbggja.",
      ".abgggjhii2ii2iikbgggja.",
      ".abggjjhiiiiiiiikbggjja.",
      ".agggjjiiiii2ikkkgggjja.",
      "..agjj1ii2ikii2kk3gjja..",
      "...ajj02iikkkiikl0jja...",
      "....aa.03kk2kkk30.aa....",
      "......0dd0dddd0dd0......",
      ".......00.0000.00.......",
    ],
    closed: [
      "...0....................",
      "..0100............00....",
      "...0110..........0110...",
      "...01220........01120...",
      "...022330000000012220...",
      "...023001411111100230...",
      "....0005561112556000....",
      ".....06000612600060.....",
      "....0665556666555550....",
      "....0695559559555950....",
      "...ab65999555599955ca...",
      "..acb555565dd55555ebba..",
      ".acbbbeeeeedf5eeeecbbga.",
      ".abbbgg11iihhhi22cbbgga.",
      ".abbggg1hiiiiiii2bbggga.",
      ".abgggjhiiiiiiiikbbggja.",
      ".abgggjhii2ii2iikbgggja.",
      ".abggjjhiiiiiiiikbggjja.",
      ".agggjjiiiii2iikkgggjja.",
      "..agjj1ii2iiii2kk3gjja..",
      "...ajj02iiikkikkl0jja...",
      "....aa.03kk2kkk30.aa....",
      "......0dd0dddd0dd0......",
      ".......00.0000.00.......",
    ],
  },
  {
    id: "skeleton",
    // The golem until 2026-11-21: the pixel art below, unused since the
    // simple faces (decision 39), is still the golem's.
    label: "Skeleton",
    names: ["Bones", "Rattle", "Marrow"],
    palette: [
      "#1c2129",
      "#7cc451",
      "#152b14",
      "#9aa4ae",
      "#56a040",
      "#77828f",
      "#3f7a33",
      "#2c333e",
      "#7df9ff",
      "#55606f",
      "#c4ccd3",
      "#8a949e",
      "#36c9e0",
      "#4a5462",
      "#8ff3ff",
      "#69737f",
      "#e8ffff",
      "#3b4351",
    ],
    open: [
      "........0122210.........",
      ".......0211111200.......",
      "......031444444330......",
      "......034563346550......",
      "......037773577750......",
      "......035883588350......",
      "......035883588350......",
      "......035555553350......",
      "...22035555775559a0.....",
      "..2144359999559993300...",
      "..24433999999999933350..",
      "..24a35555555555555550..",
      ".0baa375599c553355559b0.",
      ".0bd333759cec5555559db0.",
      "0bbf33373cegec559759bff0",
      "0bff333333ceca357559bff0",
      "0fdd3333533ca3357599fdd0",
      ".033355555533355559a330.",
      "033355555555555555933550",
      "335555555999555999h35559",
      "055555559990055993355590",
      "059999059790059990599990",
      ".00000099990059hh000000.",
      ".......0000..0000.......",
    ],
    closed: [
      "........0122210.........",
      ".......0211111200.......",
      "......031444444330......",
      "......034563346550......",
      "......037773577750......",
      "......035553555350......",
      "......035773577350......",
      "......035555555550......",
      "...22035555775559a0.....",
      "..2144359999559993300...",
      "..24433999999999933350..",
      "..24a35555555555555550..",
      ".0baa375599c553355559b0.",
      ".0bd333759cec5555559db0.",
      "0bbf33373cegec559759bff0",
      "0bff333333ceca357559bff0",
      "0fdd3333533ca3357599fdd0",
      ".033355555533355559a330.",
      "033355555555555555933550",
      "335555555999555999h35559",
      "055555559990055993355590",
      "059999059790059990599990",
      ".00000099990059hh000000.",
      ".......0000..0000.......",
    ],
  },
  {
    id: "ghost",
    label: "Ghost",
    names: ["Vesper", "Morrow", "Ash"],
    palette: [
      "#2f55b8",
      "#ffffff",
      "#eef4ff",
      "#d6e4fb",
      "#a9c3ee",
      "#16224f",
      "#7f9fd6",
    ],
    open: [
      "........................",
      ".........000000.........",
      "........01111110........",
      ".......0111122220.......",
      "......011222222220......",
      ".....01122222333220.....",
      "....0112222223333330....",
      "....0123322233333340....",
      "....0123552233553340....",
      "....0123552233552340....",
      "....0122552233552340....",
      "....0122222233322340....",
      "....0122222333333340....",
      "....0222223333333340....",
      "....0222323333333340....",
      "....0223333333333340....",
      "....0233333333333440....",
      "....0233333333444440....",
      "....0233334444444460....",
      "....0334444444444460....",
      "....0344604466044660....",
      ".....0460.0660.0660.....",
      "......00...00...00......",
      "........................",
    ],
    closed: [
      "........................",
      ".........000000.........",
      "........01111120........",
      ".......0111222220.......",
      "......011122222220......",
      ".....01122222323320.....",
      "....0122222233333330....",
      "....0122232233333340....",
      "....0123333234333340....",
      "....0125335235335340....",
      "....0122552232553340....",
      "....0122222233222340....",
      "....0122222333322340....",
      "....0222222233333340....",
      "....0222323333333440....",
      "....0223333333333440....",
      "....0233333333333440....",
      "....0233333333443460....",
      "....0233333344444460....",
      "....0334444444444460....",
      "....0344604466044660....",
      ".....0460.0660.0660.....",
      "......00...00...00......",
      "........................",
    ],
  },
  {
    id: "slime",
    label: "Slime",
    names: ["Gloop", "Mochi", "Jelly"],
    palette: [
      "#4a1238",
      "#3f9a4a",
      "#7fd36a",
      "#ffc4e1",
      "#f28fc4",
      "#fff1f8",
      "#e066aa",
      "#b8448c",
      "#ffffff",
      "#2a0d22",
      "#8a2f6e",
      "#f7a6d0",
      "#1b1424",
    ],
    open: [
      "............000.........",
      "...........01220........",
      "..........01110.........",
      "..........0120..........",
      "...........010..........",
      "..........0010..........",
      "........00333300........",
      ".......0333444440.......",
      "......034444444440......",
      ".....04445446464440.....",
      "....0655444666666440....",
      "...045556646666666660...",
      "...045540066670066660...",
      "..03453489466789466670..",
      "..03444499466699466670..",
      "..03444444466664466670..",
      ".0344446646666666666770.",
      ".04466666667796666677a0.",
      "..066666666996666b6770..",
      "..0666b666666667766770..",
      "..0667667777666bb677a0..",
      "...07777777777abb6770...",
      "..06000000000000007a0...",
      "...0..............00....",
    ],
    closed: [
      "............000.........",
      "...........01220........",
      "..........01110.........",
      "..........0120..........",
      "...........010..........",
      "..........0010..........",
      "........00333300........",
      ".......0333444440.......",
      "......044444444440......",
      ".....04445446666440.....",
      "....0655444666666440....",
      "...045556646677666660...",
      "...045540066670066660...",
      "..03453c66c66c66c66670..",
      "..034444cc4466cc466670..",
      "..03444444466644446670..",
      ".0344446446666666666770.",
      ".04466666667796666667a0.",
      "..066666666996666b6770..",
      "..0666b666666667766770..",
      "..0667667777667bb677a0..",
      "...077777777777bb6770...",
      "..06000000000000007a0...",
      "...0..............00....",
    ],
  },
  {
    id: "fox",
    label: "Fox",
    names: ["Fennel", "Rusty", "Kit"],
    palette: [
      "#3d1606",
      "#f2914a",
      "#e06a26",
      "#4a2216",
      "#b8491a",
      "#3fb8f0",
      "#b8ecff",
      "#ffbf7a",
      "#ffffff",
      "#1e1010",
      "#faf6f1",
      "#f0e8df",
      "#ddd0c4",
      "#5a2a1a",
      "#e8853f",
      "#cf6022",
      "#a64217",
      "#c9b8a8",
      "#1b1424",
    ],
    open: [
      "....010..........010....",
      "....0110........0120....",
      "....01320......01130....",
      "....0133400000011330....",
      "....0233111251113330....",
      "....0241111565111240....",
      "....0211111151221240....",
      "....0712001222002220....",
      "....0112891222891240....",
      "....0112991222991240....",
      "....0abbba2222bbbcc0.0..",
      ".....0bbbbb99bcbcc000a0.",
      "......0ccccbbdccc00aaa0.",
      ".......004cddb400..0abb0",
      "........04488440...0abb0",
      ".......077aaaa220..0eff0",
      ".......071aaab220..0efg0",
      "......0711aabb22400effg0",
      "......0111bbbb2240eefgg0",
      "......0112bbbb244eeffg0.",
      ".......022222444eeffg0..",
      ".......0bbb44cccffgg0...",
      ".......0bcc44hhh0000....",
      "........00000000........",
    ],
    closed: [
      "....010..........010....",
      "....0110........0120....",
      "....01320......01130....",
      "....0133400000011330....",
      "....0233111251113330....",
      "....0241111565111240....",
      "....0212221151222240....",
      "....0712002222002220....",
      "....011i22i22i22i240....",
      "....0111ii1222ii1240....",
      "....0abbba2222bbbbc0.0..",
      ".....0bbbbb99bbbbc000a0.",
      "......0cbccbbdccc00aaa0.",
      ".......004cddb400..0abb0",
      "........04488440...0abb0",
      ".......077aaaa220..0eff0",
      ".......071aaab220..0efg0",
      "......0711aabb22400effg0",
      "......0111bbbb2240eefgg0",
      "......0112bbbb244eeffg0.",
      ".......022222444eeffg0..",
      ".......0bbb44cccffgg0...",
      ".......0bcc44hhh0000....",
      "........00000000........",
    ],
  },
  {
    id: "myconid",
    label: "Mushroom",
    names: ["Morel", "Truffle", "Button"],
    palette: [
      "#3a0a10",
      "#ff9e8a",
      "#ee6a5c",
      "#d83a3f",
      "#fff6ec",
      "#a8212f",
      "#b08e6e",
      "#d4c3a6",
      "#3b2c1c",
      "#f7efe0",
      "#ece0c8",
      "#fffaf0",
      "#20140e",
      "#5a3a28",
      "#1b1424",
    ],
    open: [
      "..........0000..........",
      "......000011110000......",
      "....0011111222222200....",
      "...022122234422222220...",
      "..02222222344233333220..",
      ".0125442333222335533330.",
      ".0224442333333334443330.",
      "022224223333333344233350",
      "023333234333354333233550",
      ".0333333335555553354350.",
      ".0355555555555555555550.",
      "..06666666666666666660..",
      "...000007777777700000...",
      ".......890099a008.......",
      "......8b94c99a4c98......",
      ".....8899cc9aacc988.....",
      "....89999999aaaaaaa8....",
      "....8a89aaaaaaaa78a8....",
      ".....889aaaaada7788.....",
      ".......8aaaddaa78.......",
      ".......8aaaaaaa78.......",
      "........87777778........",
      ".........887788.........",
      "...........88...........",
    ],
    closed: [
      "..........0000..........",
      "......000011110000......",
      "....0011111222222200....",
      "...022122234422222220...",
      "..02222222344233333220..",
      ".0125442333222335533330.",
      ".0224442333333334443330.",
      "022224223333333344233350",
      "023333234333354333233550",
      ".0333333335555553354350.",
      ".0355555555555555555550.",
      "..06666666666666666660..",
      "...000007777777700000...",
      ".......8a00997000.......",
      "......8be4ae9e4ae0......",
      ".....8899ee99aee988.....",
      "....89999999aaaaaaa8....",
      "....8a8999aaaaaaa878....",
      ".....889aaaaada7788.....",
      ".......8aaaddaa78.......",
      ".......8aaaaaaa78.......",
      "........87777778........",
      ".........887788.........",
      "...........88...........",
    ],
  },
  {
    id: "automaton",
    label: "Clanker",
    names: ["Sprocket", "Bolt", "Tock"],
    palette: [
      "#2e1d08",
      "#ffc2bd",
      "#ff5a4f",
      "#8d8892",
      "#e0b45a",
      "#c08a34",
      "#14233a",
      "#5df2d6",
      "#946524",
      "#5e4a36",
      "#211e24",
      "#b0abb4",
      "#6b6670",
      "#ffd34f",
      "#4e4858",
      "#3c3744",
      "#15131a",
      "#2a2630",
      "#2a8f80",
    ],
    open: [
      "..........0120..........",
      "..........0220..........",
      "...........030..........",
      ".....00000003000000.....",
      "....0444444444444440....",
      "...044555555555555450...",
      "...045066666666660550...",
      "..00456677666677664500..",
      ".0334566776666776645330.",
      ".0334566776666776645330.",
      "..00456666666766665800..",
      "...055666667766666580...",
      "...055066666666660580...",
      "....0855555555555580....",
      ".....00000999900000.....",
      "...aa.000099990000.aa...",
      "..ab3a4444888844440b3a..",
      "..ab3a4245877844250b3a..",
      "..a3ca44558778455503ca..",
      "..05505d55588455550550..",
      "...005555888555888800...",
      ".....0eeeef00eeeef0.....",
      ".....gffffhggffffhg.....",
      "......ggggg..ggggg......",
    ],
    closed: [
      "..........0120..........",
      "..........0220..........",
      "...........030..........",
      ".....00000003000000.....",
      "....0444444444444440....",
      "...044555555555555450...",
      "...045066666666660550...",
      "..00456666666666664500..",
      ".0334566666666666645330.",
      ".0334566ii6666ii6645330.",
      "..00456666666766665800..",
      "...055666667766666580...",
      "...055066666666660580...",
      "....0855555555555580....",
      ".....00000999900000.....",
      "...aa.000099990000.aa...",
      "..ab3a4444888844440b3a..",
      "..ab3a4245877844250b3a..",
      "..a3ca44558778455503ca..",
      "..05505d55588455550550..",
      "...005555888555888800...",
      ".....0eeeef00eeeef0.....",
      ".....gffffhggffffhg.....",
      "......ggggg..ggggg......",
    ],
  },
  {
    id: "kraken",
    label: "Kraken",
    names: ["Inky", "Marlow", "Brine"],
    palette: [
      "#1c0d36",
      "#c6a2f0",
      "#5b35a0",
      "#9a6fd8",
      "#7448b8",
      "#56308f",
      "#f4eefc",
      "#160a2a",
      "#ffffff",
      "#8a62c8",
      "#4a2a80",
      "#6740a8",
      "#e2b6f0",
      "#1b1424",
    ],
    open: [
      "........................",
      "........00000000........",
      ".......0112113330.......",
      "......033333333230......",
      ".....03223333334430.....",
      "....0132133344444440....",
      "....0333333444442240....",
      "....0333334444444440....",
      "...013444444455554450...",
      "...033400044450004550...",
      "....0346783445678450....",
      "....0346773444677450....",
      "....0343334454433450....",
      ".....04433455744450.....",
      "....09a4444774445a90....",
      "...09b344444444555990...",
      "..09bba4554545555a9b90..",
      ".09bba00aa5555aa00bbbb0.",
      ".09bc0.0ba0aa09b0.0cbb0.",
      "099a0.09ba0bb09ba0.0baa0",
      "0bc0..0cb00bc00bc0..0ca0",
      ".00..09ba00bb00bbb0..00.",
      ".....0bb0.0bc0.0aa0.....",
      "......00...00...00......",
    ],
    closed: [
      "........................",
      "........00000000........",
      ".......0112113330.......",
      "......033333333230......",
      ".....03223333334430.....",
      "....0132133344444440....",
      "....0333333444442240....",
      "....0344344444444440....",
      "...033444444455554450...",
      "...033500044550005550...",
      "....03d444d44d444d50....",
      "....033ddd3444ddd350....",
      "....0333333454433350....",
      ".....04333455744450.....",
      "....09a4444774445a90....",
      "...09b344444444555990...",
      "..09bba4554545555a9b90..",
      ".09bba00aa5555aa00bbbb0.",
      ".09bc0.0ba0aa09b0.0cbb0.",
      "099a0.09ba0bb09ba0.0baa0",
      "0bc0..0cb00bc00bc0..0ca0",
      ".00..09ba00bb00bbb0..00.",
      ".....0bb0.0bc0.0aa0.....",
      "......00...00...00......",
    ],
  },
]

// Small overlays drawn around a creature by state.
export const EFFECTS = {
  z: { palette: ["#9db4e0"], rows: ["000", "..0", ".0.", "000"] },
  sparkle: { palette: ["#ffe7a0", "#fff8dc"], rows: [".0.", "010", ".0."] },
  alert: {
    palette: ["#3b2a06", "#f7d046", "#fff3b8"],
    rows: [
      ".00000.",
      "0121110",
      "0110110",
      "0110110",
      "0111110",
      "0110110",
      ".00000.",
      "..00...",
      "..0....",
    ],
  },
} as const

export type PixelArt = { palette: readonly string[]; rows: readonly string[] }

// One run of same-coloured pixels per row and colour, for SVG paths and
// PNG encoding alike.
export function pixelRuns(art: PixelArt) {
  const byColor = new Map<string, string[]>()
  art.rows.forEach((row, y) => {
    let x = 0
    while (x < row.length) {
      const key = row[x] ?? "."
      if (key === ".") {
        x++
        continue
      }
      let end = x + 1
      while (end < row.length && row[end] === key) end++
      const color = art.palette[PIXEL_KEYS.indexOf(key)]
      if (color) {
        const runs = byColor.get(color) ?? []
        runs.push(`M${x} ${y}h${end - x}v1h${x - end}z`)
        byColor.set(color, runs)
      }
      x = end
    }
  })
  return [...byColor].map(([color, runs]) => ({ color, d: runs.join("") }))
}

export function pixelColor(art: PixelArt, x: number, y: number) {
  const key = art.rows[y]?.[x] ?? "."
  return key === "." ? null : (art.palette[PIXEL_KEYS.indexOf(key)] ?? null)
}

const BY_ID = new Map(CREATURES.map((creature) => [creature.id, creature]))

export function isCreatureId(value: unknown): value is CreatureId {
  return typeof value === "string" && BY_ID.has(value as CreatureId)
}

export function creatureById(id: CreatureId): Creature {
  return BY_ID.get(id) ?? (CREATURES[0] as Creature)
}

// The faces a person can pick for an agent (LOR-179): Lor's little guy and
// three that are one body in one colour, so any of them takes any colour.
// The rest still draw, for agents that already wear one.
const OFFERED_CREATURES: ReadonlySet<CreatureId> = new Set([
  "lor",
  "ghost",
  "automaton",
  "kraken",
])

// What a face picker lists: the offered faces, and the one this agent
// already wears when it is no longer offered.
export function creaturesOffered(worn?: CreatureId | null) {
  return CREATURES.filter(
    (creature) => OFFERED_CREATURES.has(creature.id) || creature.id === worn
  )
}

// The colour an agent is drawn in: the one it wears, else its creature's
// own. Null for a creature this code doesn't know.
export function wornColor(agent: {
  creature: string
  color?: string | null
}): string | null {
  if (isFaceColor(agent.color)) return agent.color
  return isCreatureId(agent.creature) ? FACES[agent.creature].color : null
}

// The colour an agent keeps when its face changes: colour is picked apart
// from the face, so an offered colour follows it to another offered face.
// A face that is no longer offered comes in its own, and a colour outside
// the palette (the owl's brown) follows it nowhere. Null is the new
// creature's own.
export function colorCarried(
  from: CreatureId,
  color: string | null | undefined,
  to: CreatureId
): string | null {
  if (!OFFERED_CREATURES.has(to)) return null
  const worn = wornColor({ creature: from, color })
  if (!FACE_COLORS.some((item) => item.color === worn)) return null
  return worn === FACES[to].color ? null : worn
}

function hash(text: string, seed: number) {
  let h = seed >>> 0
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h
}

// Creatures that were replaced, ids included. An agent that picked the old
// one gets its replacement.
const REPLACED_CREATURES = new Map<string, CreatureId>([
  ["golem", "skeleton"],
  ["griffin", "alien"],
])

export const AGENT_NAME_MAX = 24

// A name people typed for the agent, cleaned; null when nothing usable is
// left. Mentions are by id, so a name only needs to read well.
export function normalizeAgentName(value: string): string | null {
  const name = value
    .replace(/[<>@#`*_~|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
  return name ? name.slice(0, AGENT_NAME_MAX).trim() : null
}

// What a prompt calls a creature: "a little dragon", "a little guy".
export function creatureNoun(id: CreatureId) {
  const creature = creatureById(id)
  return creature.noun ?? creature.label.toLowerCase()
}

// The face a channel's agent had before agents were their own rows: seeded
// on the channel id over the ten creatures of that time, which is what
// agents-from-channels.ts keeps for a channel that never picked one.
const SEEDED_CREATURES: readonly CreatureId[] = [
  "dragon",
  "alien",
  "owl",
  "skeleton",
  "ghost",
  "slime",
  "fox",
  "myconid",
  "automaton",
  "kraken",
]

export function seededCreature(seed: string): CreatureId {
  return SEEDED_CREATURES[
    hash(seed, 2166136261) % SEEDED_CREATURES.length
  ] as CreatureId
}

// A name, creature and colour for an agent. What a person picked wins. An
// agent nobody gave a face starts as Lor's little guy (LOR-179), in the
// offered colour the fewest of the workspace's other agents wear (`worn`,
// their colours), so new agents tell apart; with no `worn` the colour comes
// from the seed. A picked creature with no colour keeps its own, and so does
// a colour given as null.
export function agentIdentityFor(
  seed: string,
  picked: {
    name?: string | null
    creature?: string | null
    color?: string | null
  } = {},
  worn?: readonly (string | null | undefined)[]
): { name: string; creature: CreatureId; color: string | null } {
  const wanted =
    REPLACED_CREATURES.get(picked.creature ?? "") ?? picked.creature
  const chosen = isCreatureId(wanted) ? wanted : null
  const creature = chosen ?? "lor"
  const color = isFaceColor(picked.color)
    ? picked.color
    : chosen || picked.color === null
      ? null
      : worn
        ? leastWornColor(worn)
        : (FACE_COLORS[hash(seed, 2166136261) % FACE_COLORS.length]?.color ??
          null)
  const names = creatureById(creature).names
  const name =
    picked.name?.trim() || names[hash(seed, 374761393) % names.length] || "Lor"
  return { name, creature, color }
}
