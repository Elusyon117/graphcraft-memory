"""Clawd's modes for the Memory pane: props and faces drawn over a still Clawd, one looping scene per mode.

Every prop here is original pixel art made for this mod. Clawd himself is not drawn here: clawd.py lays these
frames over the clawd-pet mod's own still frame, read from the user's install (or over its plain stand-in).

A scene is a list of frames on a 48 x 32 grid of 4-pixel cells, laid over the pet's 192 x 128 frame space, where
Clawd's head is cells x 12-27, y 16-19, his arms x 8-31, y 20-23, and his eyes cells 14-15 and 24-25, y 18-19.
"""

W, H = 48, 32

# One character per color: (hex, opacity). Mid tones and opacities that read on a light and on a dark pane.
PALETTE = {
    "x": ("#D97757", 1), "k": ("#141413", 1),                   # Clawd's body (to repaint eyes), eyes
    "w": ("#F4F1EA", 1), "W": ("#CFCAC0", 1),                   # white, its shade
    "b": ("#7A5536", 1), "B": ("#4F3622", 1),                   # brown, dark brown
    "t": ("#B8875A", 1), "T": ("#DDBB8A", 1),                   # tan, light tan
    "m": ("#8A8A90", 1), "M": ("#45454B", 1),                   # metal, dark metal
    "L": ("#BFE3F5", 0.45), "G": ("#FFFFFF", 1),                # lens tint, glint
    "v": ("#A9A49B", 0.8),                                      # steam, smoke
    "u": ("#4467B8", 1), "U": ("#8FB0E8", 1),                   # blue, light blue
    "z": ("#8FA3D1", 1), "Z": ("#8FA3D1", 0.55),                # the Zs of sleep, a fainter one
    "C": ("#6B4226", 1),                                        # coffee
    "y": ("#F2C14E", 1), "Y": ("#E8892E", 1),                   # yellow, orange
    "r": ("#D9483B", 1), "R": ("#8E2A22", 1),                   # red, dark red
    "q": ("#7DAF6B", 1), "Q": ("#4E7D44", 1), "j": ("#EFE3C2", 1),  # map greens, map paper
    "a": ("#7CC4EA", 1), "P": ("#2F2F35", 1),                   # sweat, pan
}

EYE_AT = ((13, 18), (23, 18))  # each eye's 4 x 2 patch: the 2 x 2 eye and a cell of face either side
EYES = {
    "open": ("xkkx", "xkkx"), "closed": ("xxxx", "kkkk"), "happy": ("xkkx", "kxxk"),
    "flat": ("kkkk", "xxxx"), "left": ("kkxx", "kkxx"), "right": ("xxkk", "xxkk"),
}


def blank():
    return [["."] * W for _ in range(H)]


def put(f, sprite, x, y):
    for dy, row in enumerate(sprite):
        for dx, c in enumerate(row):
            if c != "." and 0 <= x + dx < W and 0 <= y + dy < H:
                f[y + dy][x + dx] = c


def eyes(f, left, right=None):
    for (x, y), kind in zip(EYE_AT, (left, right or left)):
        put(f, EYES[kind], x, y)


def dots(f, cells, c):
    for x, y in cells:
        put(f, [c], x, y)


# ---- sleeping: nightcap, closed eyes, Zs drifting up and left, the pompom swaying ----

NIGHTCAP = ["......UUuuuu............", "....Uuuuuuuuuu..........", "...Uuuuuuuuuuuuuu.......",
            "..Uuuuuuuuuuuuuuuuuu....", "..uuuuuuuuuuuuuuuuuuuu..", ".uuuuuuuuuuuuuuuuuu.uuu.",
            ".uuuuuuuuuuuuuuuuuu..uu.", "wwwwwwwwwwwwwwwwwwww.uu.", "WWWWWWWWWWWWWWWWWWWW..u."]
POMPOM = [".ww.", "wwww", "WwwW", ".WW."]
Z_BIG = ["zzzzz", "...z.", "..z..", ".z...", "zzzzz"]
Z_SMALL = ["ZZZZ", "..Z.", ".Z..", "ZZZZ"]
Z_PATH = [(Z_SMALL, 7, 11), (Z_SMALL, 6, 9), (Z_BIG, 5, 7), (Z_BIG, 4, 4), (Z_BIG, 3, 1)]


def sleeping():
    out = []
    for t in range(10):
        f = blank()
        put(f, NIGHTCAP, 10, 8)
        put(f, POMPOM, 30 + (t // 5), 16)
        eyes(f, "closed")
        for start in (0, 5):
            k = t - start
            if 0 <= k < len(Z_PATH):
                sprite, x, y = Z_PATH[k]
                put(f, sprite, x, y)
        out.append(f)
    return out


# ---- chill: headphones, a warm mug, steam and notes rising, a happy face ----

PHONES = ["...MMMMMMMMMMMMMM...", "..M..............M..", ".M................M.",
          "MM................MM", "MY................YM", "MY................YM", "MM................MM"]
MUG = ["..bbbbb", "..bCCCb", "bbbwwwb", "b.bwYwb", "bbbwwwb", "..bwwwb", "...bbb."]
NOTE = ["..Y..", "..YY.", "..Y.Y", "YYY..", "YYY.."]
STEAM = [[(5, 15), (4, 14), (5, 13)], [(4, 15), (5, 14), (4, 13), (5, 12)],
         [(5, 14), (4, 13), (5, 12), (4, 11)], [(4, 14), (5, 13), (4, 12)]]
NOTE_PATH = [(31, 11), (32, 9), (34, 8), (35, 6), (37, 5)]


def chill():
    out = []
    for t in range(8):
        f = blank()
        put(f, PHONES, 10, 13)
        put(f, MUG, 1, 17)
        dots(f, STEAM[t % 4], "v")
        for start in (0, 4):
            k = (t - start) % 8
            if k < len(NOTE_PATH):
                put(f, NOTE, *NOTE_PATH[k])
        eyes(f, "closed" if t == 6 else "happy")
        out.append(f)
    return out


# ---- detective: deerstalker, a magnifier over one eye (the eye big behind the glass), a glint sweeping ----

DEERSTALKER = [".....bbbbbbbbbb.....", "...bbtbbbtbbbtbbb...", "..btbbbtbbbtbbbtbb..",
               ".bbbbtbbbtbbbtbbbbb.", "BBBBBBBBBBBBBBBBBBBB", ".BBBBBBBBBBBBBBBBBB."]
LENS = ["..mmm..", ".mLLLm.", "mLLLLLm", "mLLLLLm", "mLLLLLm", ".mLLLm.", "..mmm.."]
HANDLE = [(27, 21), (28, 21), (28, 22), (29, 22), (29, 23), (30, 23), (30, 24), (31, 24)]
GLINT = [[(22, 19)], [(22, 18), (23, 17)], [(23, 17), (24, 16)], [(24, 16)], [], [], [], [], [], []]


def detective():
    out = []
    for t in range(10):
        f = blank()
        put(f, DEERSTALKER, 10, 10)
        eyes(f, "closed" if t == 7 else "open", "open")
        bob = 1 if t in (4, 5) else 0
        put(f, LENS, 21, 15 - bob)
        put(f, ["kkk", "kkk", "kkk"], 23, 17 - bob)  # the eye, magnified
        dots(f, [(x, y - bob) for x, y in HANDLE], "B")
        dots(f, [(x, y - bob) for x, y in GLINT[t]], "G")
        out.append(f)
    return out


# ---- reading: an open book held up, eyes running along the lines, a page turning ----

BOOK = [".wwwwwwrrwwwwww.", "wWWWWWwrrwWWWWWw", "wwwwwwwrrwwwwwww",
        "wWWWWwwrrwWWWWww", "wwwwwwwrrwwwwwww", "rrrrrrrrrrrrrrrr"]
PAGE = {8: (["..ww", "wwWW"], 23, 19), 9: (["ww", "wW"], 19, 18), 10: (["ww..", "WWww"], 13, 19)}


def reading():
    out = []
    for t in range(12):
        f = blank()
        put(f, BOOK, 12, 21)
        if t in PAGE:
            put(f, *PAGE[t])
        eyes(f, "closed" if t == 11 else "open" if t in PAGE else ("left", "right", "left", "right")[t // 2 % 4])
        out.append(f)
    return out


# ---- gym: headband, dumbbells curled in turn, effort marks, a bead of sweat ----

BAND = "wwwwwwwYYwwwwwww"
TAILS = [[".www", "ww..", ".ww."], ["ww..", "..ww", "w..."]]
DUMBBELL = ["MMM", "MMM", ".m.", ".m.", "MMM", "MMM"]
LEFT_Y = [14, 14, 16, 19, 19, 19, 16, 14]
EFFORT = [(13, 13), (14, 12), (25, 12), (26, 13)]
SWEAT = {3: (28, 16), 4: (28, 17), 5: (29, 19)}


def gym():
    out = []
    for t in range(8):
        f = blank()
        put(f, [BAND], 12, 16)
        put(f, TAILS[t % 2], 28, 15)
        put(f, DUMBBELL, 5, LEFT_Y[t])
        put(f, DUMBBELL, 32, LEFT_Y[(t + 4) % 8])
        if LEFT_Y[t] == 14 or LEFT_Y[(t + 4) % 8] == 14:
            dots(f, EFFORT, "Y")
        if t in SWEAT:
            put(f, ["a", "a"], *SWEAT[t])
        eyes(f, "flat")
        out.append(f)
    return out


# ---- explorer: safari hat, a backpack, a folded map with a bobbing pin, a glint of discovery ----

SAFARI = ["......TTTTTTTTTT......", ".....TTTTTTTTTTTT.....", ".....TTTTTTTTTTTT.....",
          ".....bbbbbbbbbbbb.....", "TTTTTTTTTTTTTTTTTTTTTT", ".tttttttttttttttttttt."]
MAP = ["jjjWjjjWj", "jqqWjQjWj", "jjqWQjjWq", "jjjWjjjWq", "qjjWjjjWj", "jjjWjjjWj"]
BACKPACK = [".bbbb", "bbBBb", "bbwbb", "bwwwb", "bbwbb", "bbbbb", ".b.b."]
SPARKLE = [[(38, 17), (40, 15)], [(39, 16), (41, 18), (37, 15)]]


def explorer():
    out = []
    for t in range(8):
        f = blank()
        put(f, SAFARI, 9, 10)
        put(f, BACKPACK, 3, 17)
        put(f, MAP, 28, 18)
        put(f, ["r", "R"], 33, 19 - (t % 4 == 1))
        dots(f, SPARKLE[t // 2 % 2], "y")
        eyes(f, "closed" if t == 5 else "right")
        out.append(f)
    return out


# ---- chef: a tall toque, a pan, bits of memory tossed and caught ----

TOQUE = ["...ww..ww.....", ".wwwwwwwwwww..", "wwwwwwwwwwwwww", "wwwwwWwwwwWwww", "wwwwwwwwwwwwww",
         ".wwwwwwwwwwww.", "..wwwwwwwwww..", "..wwwwwwwwww..", "..WWWWWWWWWW..", "..WWWWWWWWWW.."]
PAN = ["....P......P", "mmmmPPPPPPPP", ".....PPPPPP."]
TOSS = [[(37, 20), (39, 20), (38, 19)], [(37, 18), (39, 18), (38, 17)], [(36, 15), (40, 16), (38, 14)],
        [(36, 13), (41, 14), (38, 12)], [(36, 12), (41, 13), (38, 11)], [(37, 14), (40, 15), (38, 13)],
        [(37, 17), (39, 17), (38, 16)], [(37, 19), (39, 19), (38, 18)], [(37, 20), (39, 20), (38, 19)]]


def chef():
    out = []
    for t in range(9):
        f = blank()
        put(f, TOQUE, 13, 6)
        put(f, PAN, 31, 20 - (t == 1))
        for i, (x, y) in enumerate(TOSS[t]):
            put(f, ["yY" if i % 2 else "Yy"], x, y)
        eyes(f, "closed" if t == 8 else "open", "right")
        out.append(f)
    return out


# ---- rocket: a press of the button, and memory launches ----

BOX = ["MMMMM", "MmmmM", "MMMMM"]
ROCKET = ["...u...", "..uuu..", ".uuuuu.", ".wwwww.", ".wwUww.", ".wUUUw.", ".wwUww.", ".wwwww.",
          "uwwwwwu", "uu.w.uu", "u.MMM.u"]
FLAME = [["..yYy..", "...y..."], ["..YyY..", "..yYy..", "...y..."]]
ROCKET_Y = [17, 17, 17, 16, 14, 11, 7, 2, -4, -11, -20, -20]
SMOKE = [".vv.", "vvvv"]


def rocket():
    out = []
    for t in range(12):
        f = blank()
        pressed = t in (1, 2)
        put(f, ["rr"], 33, 22 if pressed else 21)
        put(f, BOX, 32, 23)
        y = ROCKET_Y[t]
        put(f, ROCKET, 39, y)
        if 1 <= t <= 9:
            put(f, FLAME[t % 2], 39, y + 11)
        if 1 <= t <= 5:
            put(f, SMOKE, 36, 28)
            put(f, SMOKE, 43, 28)
        elif 6 <= t <= 9:
            dots(f, [(37, 29), (45, 29)], "v")
        eyes(f, "flat" if t < 3 else "happy" if t < 10 else "open")
        out.append(f)
    return out


# name: (frames, ms per frame, viewBox in frame pixels: x, y, width, height, alt text)
MODES = {
    "sleeping": (sleeping, 240, (0, 0, 144, 128), "Clawd asleep in a nightcap"),
    "chill": (chill, 200, (0, 16, 160, 112), "Clawd with headphones and a mug of coffee"),
    "detective": (detective, 160, (32, 36, 104, 92), "Clawd the detective, searching memory with a magnifier"),
    "reading": (reading, 180, (32, 56, 96, 72), "Clawd reading through what he learned"),
    "gym": (gym, 170, (16, 44, 128, 84), "Clawd lifting weights, working on problems"),
    "explorer": (explorer, 200, (8, 36, 160, 92), "Clawd the explorer with a map of your projects"),
    "chef": (chef, 140, (32, 20, 144, 108), "Clawd the chef, merging duplicates in a pan"),
    "rocket": (rocket, 150, (32, 0, 160, 128), "Clawd launching memory with a rocket"),
}

# The whole scene, Clawd and props, lifted by this many frame pixels per frame: breathing, a nod to the music.
BOB = {"sleeping": [0, 0, 0, 0, 0, -2, -2, -2, -2, -2], "chill": [0, -2, 0, -2, 0, -2, 0, -2]}
