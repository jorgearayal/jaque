// Entrenador de finales: posiciones clave verificadas con Stockfish 17.
// goal: 'win' (dar mate), 'promote' (coronar), 'draw' (lograr tablas o aguantar `hold` jugadas).
export const DRILL_GROUPS = [
  { id: 'mates', label: 'Mates básicos', items: [
    { id: 'kq', name: 'Dama y rey contra rey', fen: '8/8/8/4k3/8/8/8/3QK3 w - - 0 1', goal: 'win', level: 1,
      tip: 'Encierra al rey con la dama a salto de caballo y acerca tu rey. Cuidado con el ahogado.' },
    { id: 'krr', name: 'Escalera con dos torres', fen: '8/8/8/4k3/8/8/8/R3K2R w - - 0 1', goal: 'win', level: 1,
      tip: 'Las torres se turnan para empujar al rey fila por fila hasta el borde.' },
    { id: 'kr', name: 'Torre y rey contra rey', fen: '8/8/8/4k3/8/8/8/R3K3 w - - 0 1', goal: 'win', level: 2,
      tip: 'Usa la torre para cortar y tu rey para tomar la oposición; da jaque cuando los reyes estén enfrentados.' },
    { id: 'kbb', name: 'Dos alfiles', fen: '8/8/8/4k3/8/8/8/2B1KB2 w - - 0 1', goal: 'win', level: 3,
      tip: 'Los alfiles juntos forman una barrera diagonal; llévalo a una esquina, cualquiera sirve.' },
    { id: 'kbn', name: 'Alfil y caballo', fen: '8/8/8/4k3/8/8/8/1N2KB2 w - - 0 1', goal: 'win', level: 4,
      tip: 'El mate solo se da en una esquina del color de tu alfil. Tienes 50 jugadas: es el final más difícil de los básicos.' },
  ] },
  { id: 'peones', label: 'Finales de peones', items: [
    { id: 'kp6', name: 'Rey en sexta delante del peón', fen: '4k3/8/4K3/4P3/8/8/8/8 w - - 0 1', goal: 'promote', level: 1,
      tip: 'Con el rey delante del peón en sexta, se gana siempre: no dejes que el rey negro bloquee la casilla de coronación.' },
    { id: 'kpopp', name: 'La oposición', fen: '8/8/8/3k4/8/3K4/3P4/8 b - - 0 1', me: 'w', goal: 'promote', level: 2,
      tip: 'Empiezan las negras. Avanza el rey antes que el peón y quédate con la oposición.' },
    { id: 'kpdef', name: 'Defensa de rey contra rey y peón', fen: '8/8/8/4k3/4P3/4K3/8/8 b - - 0 1', goal: 'draw', hold: 25, level: 2,
      tip: 'Mantente delante del peón y, cuando retrocedas, hazlo en línea recta para recuperar la oposición.' },
  ] },
  { id: 'torres', label: 'Finales de torres', items: [
    { id: 'lucena', name: 'Posición de Lucena', fen: '1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1', goal: 'promote', level: 3,
      tip: 'Construye el puente: lleva tu torre a la cuarta fila para cubrir a tu rey de los jaques laterales.' },
    { id: 'philidor', name: 'Posición de Philidor', fen: '4k3/8/r7/4PK2/8/8/8/7R b - - 0 1', goal: 'draw', hold: 30, level: 3,
      tip: 'Torre en tu tercera fila hasta que el peón avance; después, jaques desde atrás.' },
  ] },
  { id: 'dama', label: 'Dama y piezas menores', items: [
    { id: 'qp7', name: 'Dama contra peón en séptima', fen: '8/8/8/8/8/8/3pk3/Q5K1 w - - 0 1', goal: 'win', level: 3,
      tip: 'Jaques y clavadas para obligar al rey a ponerse delante del peón; cada vez que lo haga, acerca tu rey.' },
    { id: 'qpc', name: 'Defiende con peón de alfil', fen: '6K1/8/8/8/8/8/2pk4/6Q1 b - - 0 1', goal: 'draw', hold: 25, level: 3,
      tip: 'Con peón de alfil hay un truco: lleva el rey a la esquina; si la dama toma el peón, queda ahogado.' },
    { id: 'qpa', name: 'Defiende con peón de torre', fen: '6K1/8/8/8/8/8/p1k5/6Q1 b - - 0 1', goal: 'draw', hold: 25, level: 2,
      tip: 'Con peón de torre, el rey en la esquina delante del peón queda ahogado si la dama se acerca sin cuidado.' },
    { id: 'kqkr', name: 'Dama contra torre', fen: '8/8/8/3k4/8/3r4/8/3QK3 w - - 0 1', goal: 'win', level: 4,
      tip: 'Separa la torre de su rey con dobles ataques. Paciencia: lleva muchas jugadas.' },
    { id: 'rvb', name: 'Defiende torre contra alfil', fen: '8/8/8/4k3/8/4b3/8/4K2R b - - 0 1', goal: 'draw', hold: 30, level: 3,
      tip: 'Lleva tu rey a la esquina del color contrario al de tu alfil: ahí no hay mate.' },
  ] },
];
export const DRILLS = DRILL_GROUPS.flatMap((g) => g.items.map((d) => ({ ...d, group: g.id, me: d.me || d.fen.split(' ')[1] })));
export const goalText = (d) => (d.goal === 'win' ? 'Da jaque mate' : d.goal === 'promote' ? 'Corona el peón' : `Logra tablas o aguanta ${d.hold} jugadas`);
