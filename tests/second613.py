#!/usr/bin/env python3
"""A second reading of CR 613, to set beside the site's.

    python3 tests/second613.py                  1,200 boards of five cards, the same ones every time (about 30 seconds)
    python3 tests/second613.py --boards N --cards K --seed S       (N of any of the cards, and N of those that make each other apply)
    python3 tests/second613.py --only "Ashaya, Soul of the Wild;Yavimaya, Cradle of Growth;Living Lands"      (prefix "2:" for the opponent's)

54 cards that change what others are (and Forests, a Sol Ring, creatures ... to change) are written down here from their words alone, and CR 613
is applied to them from the rules alone: never from the site's code. That says what every permanent on a board of several of them must be: types, subtypes, colors, power
and toughness, keywords; and which effect depends on which. A board on which the site says something else is a finding. The two were written
apart, so either may be wrong: read the rule.
"""
import collections
import copy
import json
import os
import random
import sys

import pool
import sweep

BL=['Plains','Island','Swamp','Mountain','Forest']; LT=set(BL+['Desert'])
CT=['Bear','Bird','Dryad','Ooze','Juggernaut','Saproling','Elf','Elemental','Vampire','Sliver','Goblin','Illusion','Shapeshifter','Nymph','Human','Wizard','Merfolk','Boar','Cat','Raccoon','Bard','Plant','Druid','Leviathan','Soldier','Scarecrow','Warrior','Ally','Vedalken','Tyranid']
CTS=set(CT)
def obj(n,own,types,subs='',sup='',col='',mv=0,pt=None,kw='',tok=False,txt=True):
    return dict(n=n,own=own,types=set(types.split()),subs=set(subs.split()),sup=set(sup.split()),col=set(col),mv=mv,p=pt[0] if pt else None,t=pt[1] if pt else None,kw=set(kw.split(',')) if kw else set(),cant=set(),tok=tok,text=txt)
isc=lambda s:'Creature' in s['types']; isl=lambda s:'Land' in s['types']; isa=lambda s:'Artifact' in s['types']; ise=lambda s:'Enchantment' in s['types']
def add(t='',su='',sp=''):
    def f(s):
        s['types']|=set(t.split()); s['subs']|=set(su.split()); s['sup']|=set(sp.split())
    return f
def allc(s): s['subs']|=CTS
def setland(x):
    def f(s):
        s['subs']=(s['subs']-LT)|{x}; s['text']=False; s['kw']=set()      # 305.7: loses the abilities of its rules text
    return f
def setcre(x):
    def f(s): s['subs']=(s['subs']-CTS)|{x}
    return f
def col(c):
    def f(s): s['col']=set(c)
    return f
def addcol(c):
    def f(s): s['col']|=set(c)
    return f
def lose(s): s['text']=False; s['kw']=set()
def losek(*k):
    def f(s): s['kw']-=set(k)
    return f
def gain(*k):
    def f(s): s['kw']|=set(k)-s['cant']
    return f
def cant(k):
    def f(s): s['kw'].discard(k); s['cant'].add(k)
    return f
def pt(a,b):
    def f(s): s['p'],s['t']=a,b
    return f
def ptmv(s): s['p']=s['t']=s['mv']
def losenm(s):
    s['text']=False; s['kw']=set()
E=lambda who,**L:(who,{ {'l4':4,'l5':5,'l6':6,'l7':7.2}[k]:v for k,v in L.items()})
you=lambda s,o:s['own']==o['own']; other=lambda s,o:s is not o and s['n']!=o['n']
C={}
def card(n,o,*effs): C[n]=(o,effs)
L=lambda n,**k:obj(n,0,**k)
card('Urborg, Tomb of Yawgmoth',L('x',types='Land',sup='Legendary'),E(lambda s,o:isl(s),l4=add(su='Swamp')))
card('Yavimaya, Cradle of Growth',L('x',types='Land',sup='Legendary'),E(lambda s,o:isl(s),l4=add(su='Forest')))
card('Dryad of the Ilysian Grove',L('x',types='Enchantment Creature',subs='Nymph Dryad',col='G',mv=3,pt=(2,4)),E(lambda s,o:isl(s) and you(s,o),l4=add(su=' '.join(BL))))
card('Maskwood Nexus',L('x',types='Artifact',mv=4),E(lambda s,o:isc(s) and you(s,o),l4=allc))
card('Ashaya, Soul of the Wild',L('x',types='Creature',subs='Elemental',sup='Legendary',col='G',mv=5,pt=(-1,-1)),E(lambda s,o:isc(s) and you(s,o) and not s['tok'],l4=add('Land','Forest')))
card('Blood Moon',L('x',types='Enchantment',col='R',mv=3),E(lambda s,o:isl(s) and 'Basic' not in s['sup'],l4=setland('Mountain')))
card('Magus of the Moon',L('x',types='Creature',subs='Human Wizard',col='R',mv=3,pt=(2,2)),E(lambda s,o:isl(s) and 'Basic' not in s['sup'],l4=setland('Mountain')))
card('Harbinger of the Seas',L('x',types='Creature',subs='Merfolk Wizard',col='U',mv=3,pt=(2,2)),E(lambda s,o:isl(s) and 'Basic' not in s['sup'],l4=setland('Island')))
card('Leyline of the Guildpact',L('x',types='Enchantment',col='WUBRG',mv=4),E(lambda s,o:not isl(s) and you(s,o),l5=col('WUBRG')),E(lambda s,o:isl(s) and you(s,o),l4=add(su=' '.join(BL))))
card('Mycosynth Lattice',L('x',types='Artifact',mv=6),E(lambda s,o:True,l4=add('Artifact')),E(lambda s,o:True,l5=col('')))
card('Ygra, Eater of All',L('x',types='Creature',subs='Elemental Cat',sup='Legendary',col='BG',mv=5,pt=(6,6)),E(lambda s,o:isc(s) and other(s,o),l4=add('Artifact','Food'),l6=gain('foodability')))
card('Stormtide Leviathan',L('x',types='Creature',subs='Leviathan',col='U',mv=8,pt=(8,8)),E(lambda s,o:isl(s),l4=add(su='Island')))
card('Prismatic Omen',L('x',types='Enchantment',col='G',mv=2),E(lambda s,o:isl(s) and you(s,o),l4=add(su=' '.join(BL))))
card('Leyline of Transformation',L('x',types='Enchantment',col='U',mv=4),E(lambda s,o:isc(s) and you(s,o),l4=add(su='Goblin')))
card('Arcane Adaptation',L('x',types='Enchantment',col='U',mv=3),E(lambda s,o:isc(s) and you(s,o),l4=add(su='Goblin')))
card('March of the World Ooze',L('x',types='Enchantment',col='G',mv=6),E(lambda s,o:isc(s) and you(s,o),l4=add(su='Ooze'),l7=pt(6,6)))
card('Encroaching Mycosynth',L('x',types='Artifact',col='U',mv=4),E(lambda s,o:not isl(s) and you(s,o),l4=add('Artifact')))
card('Biotransference',L('x',types='Enchantment',col='B',mv=4),E(lambda s,o:isc(s) and you(s,o),l4=add('Artifact')))
card('Conspiracy',L('x',types='Enchantment',col='B',mv=5),E(lambda s,o:isc(s) and you(s,o),l4=setcre('Goblin')))
card('Dune Chanter',L('x',types='Creature',subs='Plant Druid',col='G',mv=3,pt=(2,3),kw='Reach'),E(lambda s,o:isl(s) and you(s,o),l4=add(su='Desert')))
card('Kudo, King Among Bears',L('x',types='Creature',subs='Bear',sup='Legendary',col='GW',mv=2,pt=(2,2)),E(lambda s,o:isc(s) and other(s,o),l4=add(su='Bear'),l7=pt(2,2)))
card('Graaz, Unstoppable Juggernaut',L('x',types='Artifact Creature',subs='Juggernaut',sup='Legendary',mv=8,pt=(7,5)),E(lambda s,o:isc(s) and other(s,o) and you(s,o),l4=add(su='Juggernaut'),l7=pt(5,3)))
card('Life and Limb',L('x',types='Enchantment',col='G',mv=4),E(lambda s,o:'Forest' in s['subs'] or 'Saproling' in s['subs'],l4=add('Creature Land','Saproling Forest'),l5=col('G'),l7=pt(1,1)))
card('Enchanted Evening',L('x',types='Enchantment',col='WU',mv=5),E(lambda s,o:True,l4=add('Enchantment')))
card("Nature's Revolt",L('x',types='Enchantment',col='G',mv=5),E(lambda s,o:isl(s),l4=add('Creature'),l7=pt(2,2)))
card('Living Plane',L('x',types='Enchantment',sup='World',col='G',mv=4),E(lambda s,o:isl(s),l4=add('Creature'),l7=pt(1,1)))
card('Living Lands',L('x',types='Enchantment',col='G',mv=4),E(lambda s,o:'Forest' in s['subs'],l4=add('Creature'),l7=pt(1,1)))
card('Kormus Bell',L('x',types='Artifact',mv=4),E(lambda s,o:'Swamp' in s['subs'],l4=add('Creature'),l5=col('B'),l7=pt(1,1)))
card('Opalescence',L('x',types='Enchantment',col='W',mv=4),E(lambda s,o:ise(s) and s is not o and s['n']!=o['n'] and 'Aura' not in s['subs'],l4=add('Creature'),l7=ptmv))
card('Xenograft',L('x',types='Enchantment',col='U',mv=5),E(lambda s,o:isc(s) and you(s,o),l4=add(su='Goblin')))
card('March of the Machines',L('x',types='Enchantment',col='U',mv=4),E(lambda s,o:isa(s) and not isc(s),l4=add('Artifact Creature'),l7=ptmv))
card("Titania's Song",L('x',types='Enchantment',col='G',mv=4),E(lambda s,o:isa(s) and not isc(s),l4=add('Artifact Creature'),l6=lose,l7=ptmv))
card('Mephidross Vampire',L('x',types='Creature',subs='Vampire',col='B',mv=6,pt=(3,4),kw='Flying'),E(lambda s,o:isc(s) and you(s,o),l4=add(su='Vampire')))
card('Celestial Dawn',L('x',types='Enchantment',col='W',mv=3),E(lambda s,o:isl(s) and you(s,o),l4=setland('Plains')),E(lambda s,o:not isl(s) and you(s,o),l5=col('W')))
card('Conversion',L('x',types='Enchantment',col='W',mv=4),E(lambda s,o:'Mountain' in s['subs'],l4=setland('Plains')))
card('Glaciers',L('x',types='Enchantment',col='WU',mv=4),E(lambda s,o:'Mountain' in s['subs'],l4=setland('Plains')))
card('Natural Emergence',L('x',types='Enchantment',col='RG',mv=4),E(lambda s,o:isl(s) and you(s,o),l4=add('Creature'),l6=gain('First strike'),l7=pt(2,2)))
card('Dress Down',L('x',types='Enchantment',col='U',mv=2),E(lambda s,o:isc(s),l6=lose))
card('Humility',L('x',types='Enchantment',col='W',mv=4),E(lambda s,o:isc(s),l6=lose,l7=pt(1,1)))
card('Gravity Sphere',L('x',types='Enchantment',sup='World',col='R',mv=3),E(lambda s,o:isc(s),l6=losek('Flying')))
card('Archetype of Imagination',L('x',types='Enchantment Creature',subs='Human Wizard',col='U',mv=6,pt=(3,2)),E(lambda s,o:isc(s) and you(s,o),l6=gain('Flying')),E(lambda s,o:isc(s) and not you(s,o),l6=cant('Flying')))
card('Archetype of Courage',L('x',types='Enchantment Creature',subs='Human Soldier',col='W',mv=3,pt=(2,2)),E(lambda s,o:isc(s) and you(s,o),l6=gain('First strike')),E(lambda s,o:isc(s) and not you(s,o),l6=cant('First strike')))
card('Darkest Hour',L('x',types='Enchantment',col='B',mv=1),E(lambda s,o:isc(s),l5=col('B')))
card('Thran Lens',L('x',types='Artifact',mv=2),E(lambda s,o:True,l5=col('')))
card("Painter's Servant",L('x',types='Artifact Creature',subs='Scarecrow',mv=2,pt=(1,3)),E(lambda s,o:True,l5=addcol('R')))
card('Ghostflame Sliver',L('x',types='Creature',subs='Sliver',col='BR',mv=2,pt=(2,2)),E(lambda s,o:'Sliver' in s['subs'],l5=col('')))
card('Rootpath Purifier',L('x',types='Creature',subs='Elf Druid',col='G',mv=4,pt=(3,4)),E(lambda s,o:isl(s) and you(s,o),l4=add(sp='Basic')))
card('Bello, Bard of the Brambles',L('x',types='Creature',subs='Raccoon Bard',sup='Legendary',col='RG',mv=3,pt=(3,3)),E(lambda s,o:o['own']==0 and you(s,o) and s['mv']>=4 and ((isa(s) and 'Equipment' not in s['subs']) or (ise(s) and 'Aura' not in s['subs'])),l4=add('Creature','Elemental'),l6=gain('Indestructible','Haste'),l7=pt(4,4)))
card('Toph, the First Metalbender',L('x',types='Creature',subs='Human Warrior Ally',sup='Legendary',col='RGW',mv=4,pt=(3,3)),E(lambda s,o:isa(s) and you(s,o) and not s['tok'],l4=add('Land')))
card('Hivestone',L('x',types='Artifact',mv=2),E(lambda s,o:isc(s) and you(s,o),l4=add(su='Sliver')))
card('Swampbenders',L('x',types='Creature',subs='Human Druid Ally',col='G',mv=6,pt=(-2,-2)),E(lambda s,o:isl(s) and you(s,o),l4=add(su='Swamp')))
card('Ambush Commander',L('x',types='Creature',subs='Elf',col='G',mv=5,pt=(2,2)),E(lambda s,o:'Forest' in s['subs'] and you(s,o),l4=add('Creature','Elf'),l5=col('G'),l7=pt(1,1)))
card('Toxicrene',L('x',types='Creature',subs='Tyranid',col='G',mv=4,pt=(2,4),kw='Reach,Deathtouch'),E(lambda s,o:isl(s),l6=lose))
card('Dismiss into Dream',L('x',types='Enchantment',col='U',mv=7),E(lambda s,o:isc(s) and not you(s,o),l4=add(su='Illusion')))
W=[('Grizzly Bears',0,dict(types='Creature',subs='Bear',col='G',mv=2,pt=(2,2),txt=False)),('Forest',0,dict(types='Land',subs='Forest',sup='Basic',txt=False)),('Reliquary Tower',0,dict(types='Land')),('Sol Ring',0,dict(types='Artifact',mv=1)),('Intangible Virtue',0,dict(types='Enchantment',col='W',mv=2)),('Dryad Arbor',0,dict(types='Land Creature',subs='Forest Dryad',col='G',pt=(1,1),txt=False)),('Mountain',0,dict(types='Land',subs='Mountain',sup='Basic',txt=False)),
   ('Storm Crow',1,dict(types='Creature',subs='Bird',col='U',mv=2,pt=(1,2),kw='Flying',txt=False)),('Swamp',1,dict(types='Land',subs='Swamp',sup='Basic',txt=False)),('Command Tower',1,dict(types='Land')),('Worn Powerstone',1,dict(types='Artifact',mv=3))]
def board(names):
    st=[obj(n,o,**k) for n,o,k in W]; srcs=[]
    for i,(n,o) in enumerate(names):
        s=copy.deepcopy(C[n][0]); s['n']=n; s['own']=o; s['src']=True; st.append(s); srcs.append((s,C[n][1]))
    return st,srcs
def snap(s): return copy.deepcopy(s)
def evaluate(names):
    st,srcs=board(names); effs=[]; notes=[]
    for i,(s,es) in enumerate(srcs):
        for j,(who,Ls) in enumerate(es): effs.append(dict(o=s,who=who,L=Ls,ts=i,j=j,started=None,first=min(Ls),name=s['n']))
    def exists(e,o): return e['started'] is not None or o['text']
    def members(e,ST):
        if e['started'] is not None: return e['started']
        o=ST[st.index(e['o'])] if ST is not st else e['o']
        return [i for i,s in enumerate(ST) if e['who'](s,o)] if exists(e,o) else None
    for lay in (4,5,6,7.1,7.2):
        if lay==7.1:
            for s in st:
                if s['p'] in(-1,-2) and s['text']:
                    v=sum(1 for x in st if x['own']==s['own'] and isl(x)) if s['p']==-1 else sum(1 for x in st if 'Swamp' in x['subs'])
                    s['p']=s['t']=v
                elif s['p'] in(-1,-2): s['p']=s['t']=0
            continue
        rest=sorted([e for e in effs if lay in e['L']],key=lambda e:(e['ts'],e['j']))
        def after(b):
            ST=[snap(s) for s in st]; m=members(b,st)
            for i in m or []: b['L'][lay](ST[i])
            return ST
        while rest:
            dep={}
            for a in rest:
                base=members(a,st); dep[id(a)]=[]
                for b in rest:
                    if b is a or b['o'] is a['o'] and a['j']==b['j'] : continue
                    ST=after(b); o=ST[st.index(a['o'])]
                    now=a['started'] if a['started'] is not None else ([i for i,s in enumerate(ST) if a['who'](s,o)] if o['text'] else None)
                    ch=now!=base
                    # "can't have or gain X": what the grant does changes
                    if lay==6 and not ch and base:
                        def res(X): 
                            Y=[snap(s) for s in X]
                            for i in base: a['L'][lay](Y[i])
                            return Y
                        g1=[ 'Flying' in s['cant'] or 'First strike' in s['cant'] for s in st]; g2=['Flying' in s['cant'] or 'First strike' in s['cant'] for s in ST]
                        if g1!=g2 and any(g1[i]!=g2[i] for i in base) and a['L'][lay].__qualname__.startswith('gain'): 
                            t1=[snap(s) for s in st]; t2=[snap(s) for s in ST]
                            for i in base:
                                k1=set(t1[i]['kw']); a['L'][lay](t1[i]); a['L'][lay](t2[i])
                            ch=any((t1[i]['kw']-st[i]['kw'])!=(t2[i]['kw']-ST[i]['kw']) for i in base)
                    if ch: dep[id(a)].append(b)
            def reach(x,y,seen):
                for z in dep[id(x)]:
                    if z is y: return True
                    if id(z) not in seen:
                        seen.add(id(z))
                        if reach(z,y,seen): return True
                return False
            real={id(a):[b for b in dep[id(a)] if not reach(b,a,set())] for a in rest}
            loops=[(a['name'],b['name']) for a in rest for b in dep[id(a)] if b not in real[id(a)]]
            for a in rest:
                for b in real[id(a)]: notes.append((str(lay),a['name'],b['name']))
            nxt=next((a for a in rest if not real[id(a)]),rest[0])
            m=members(nxt,st)
            if nxt['first']==lay and nxt['started'] is None and m is not None: nxt['started']=m
            for i in m or []: nxt['L'][lay](st[i])
            rest.remove(nxt)
    return st,notes


KW = ['Flying', 'First strike', 'Indestructible', 'Haste', 'Reach', 'Deathtouch']


def show(s):
    c = 'Creature' in s['types']
    subs = s['subs'] & (CTS | LT | {'Food'}) if c or isl(s) else s['subs'] & (LT | {'Food'})
    return [s['n'], s['own'], sorted(s['types']), sorted(subs), 'Basic' in s['sup'], ''.join(sorted(s['col'])), [s['p'], s['t']] if c else None, sorted(k for k in KW if k in s['kw'])]


# Effects that make each other apply: loops of three and more (CR 613.8b) come of these.
LOOPY = ['Ashaya, Soul of the Wild', 'Toph, the First Metalbender', 'Yavimaya, Cradle of Growth', 'Living Lands', 'Blood Moon', 'Kormus Bell', 'Life and Limb',
         'Ambush Commander', 'Conversion', 'Opalescence', 'Enchanted Evening', 'Biotransference', 'March of the Machines', 'Urborg, Tomb of Yawgmoth', "Nature's Revolt"]

JS = r"""
function probe(card, fi, out) {
  const TYPES = new Set(ALL.types);
  for (const i of card._boards) {
    witnessBoard = false; resetBoard(); Battlefield.clear(); if (Battlefield.players.length < 2) Battlefield.addPlayer('Opp');
    const ids = [], reset = resetBoard; resetBoard = () => {};
    const names = [...ALL.witnesses, ...ALL.boards[i]];
    for (const [name, o] of names) { Battlefield.activePlayerId = PID(o); const p = addAs(ALL.cards[name], 0, false, PID(o)); ids.push(p.id); }
    resetBoard = reset; Battlefield.activePlayerId = PID(0); Battlefield._invalidate();
    const states = Battlefield.getAllFinalStates();
    out({ i, s: ids.map((id, j) => {
      const s = states.get(id), kept = s.abilities.map(a => a.toLowerCase());
      return [names[j][0], s.controller === PID(0) ? 0 : 1, [...s.types].sort(), [...new Set(s.subtypes)].filter(x => TYPES.has(x)).sort(), (s.supertypes || []).includes('Basic'), [...s.colors].sort().join(''),
        s.types.includes('Creature') ? [s.power, s.toughness] : null, ALL.keywords.filter(q => kept.some(a => a.split(/, /).includes(q.toLowerCase()))).sort()];
    }) });
  }
}
"""


def main():
    a = sys.argv[1:]
    opt = lambda k, d: a[a.index(k) + 1] if k in a else d
    names = sorted(C)
    if '--only' in a:
        boards = [[(n[2:], 1) if n.startswith('2:') else (n, 0) for n in opt('--only', '').split(';')]]
    else:
        rnd = random.Random(int(opt('--seed', 613)))
        draw = lambda of, many: [[(n, 1 if rnd.random() < .25 else 0) for n in rnd.sample(of, int(opt('--cards', 5)))] for _ in range(many)]
        many = int(opt('--boards', 600))
        boards = draw(names, many) + draw(LOOPY, many)
    wanted = set(names) | {w[0] for w in W}
    cards, _ = sweep.load_cards(wanted, None, sweep.CARD_FIELDS)
    data = {'boards': boards, 'witnesses': [w[:2] for w in W], 'cards': {c['name']: c for c in cards if c['name'] in wanted and 'Token' not in c['type_line']}, 'keywords': KW, 'types': sorted(CTS | LT | {'Food'})}
    missing = wanted - set(data['cards'])
    if missing:
        sys.exit('Not in the card file: ' + ', '.join(sorted(missing)))
    parts = min(len(boards), 6 * max(2, (os.cpu_count() or 4) - 1))
    said = pool.run_script('const ALL = ' + json.dumps(data) + ';\n' + JS, [{'name': 'part', '_boards': list(range(k, len(boards), parts))} for k in range(parts)])
    got, bad, of = {}, [], collections.Counter()
    for x in said:
        if 'i' in x:
            got[x['i']] = x['s']
        else:
            bad.append('crash: ' + str(x)[:600])
    for i, board_ in enumerate(boards):
        if i not in got:
            bad.append('no answer for ' + str(board_))
            continue
        state, notes = evaluate(board_)
        differ = []
        for m, x in zip([show(s) for s in state], got[i]):
            if 'Creature' not in x[2] and 'Land' not in x[2]:
                x[3] = [q for q in x[3] if q in LT or q == 'Food']
            if m != x:
                differ.append((m, x))
        if differ:
            of.update(n for n, _ in board_)
            bad.append('\n'.join([' | '.join(n + (' (opponent\'s)' if o else '') for n, o in board_)] + ['   the rules say %s\n   the site says %s' % d for d in differ[:3]] +
                                 ['   depends: layer %s, %s on %s' % n for n in notes[:8]]))
    for b in bad[:12]:
        print(b)
    print('%d boards, %d differ%s' % (len(boards), len(bad), ': most often with ' + ', '.join('%s (%d)' % x for x in of.most_common(6)) if of else ''))
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
