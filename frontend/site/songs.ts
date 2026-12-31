/* What plays on the page: 46 real works. Recordings (CC0 and public domain) by Kimiko Ishizaka and Musopen, paintings (CC0)
   from the Art Institute of Chicago. The files lie beside the built page under media/, by the painting's number. */
type Kind = "piano" | "strings" | "orchestra"

export interface Song {
  /** name of its files under media/ */
  file: string
  kind: Kind
  composer: string
  album: string
  title: string
  year: number
  played: string
  painting: string
  painter: string
}

const list: [string, Kind, string, string, string, number, string, string, string][] = [
  ["163", "piano", "J.S. Bach", "Goldberg Variations", "Aria", 1741, "Kimiko Ishizaka", "Flower Clouds", "Odilon Redon"],
  ["155", "piano", "J.S. Bach", "The Well-Tempered Clavier", "Prelude in C major", 1722, "Kimiko Ishizaka", "Portrait of Ari Redon", "Odilon Redon"],
  ["193", "strings", "Joseph Haydn", "The Lark Quartet", "Allegro moderato", 1790, "Musopen", "The Song of the Lark", "Jules Breton"],
  ["64", "strings", "W.A. Mozart", "String Quartet No. 15", "Allegro moderato", 1783, "Musopen", "Woman Reading", "Édouard Manet"],
  ["205", "strings", "W.A. Mozart", "The Dissonance Quartet", "Andante cantabile", 1785, "Musopen", "Lozenge Composition with Yellow, Black, Blue, Red, and Gray", "Piet Mondrian"],
  ["172", "orchestra", "W.A. Mozart", "The Marriage of Figaro", "Overture", 1786, "Musopen", "The Races at Longchamp", "Édouard Manet"],
  ["90", "orchestra", "W.A. Mozart", "Symphony No. 40", "Molto allegro", 1788, "Musopen", "Arlésiennes", "Paul Gauguin"],
  ["107", "orchestra", "W.A. Mozart", "The Magic Flute", "Overture", 1791, "Musopen", "Mahana no atua", "Paul Gauguin"],
  ["144", "strings", "Ludwig van Beethoven", "String Quartet No. 6", "Allegro con brio", 1800, "Musopen", "Apples", "Henri Matisse"],
  ["15", "orchestra", "Ludwig van Beethoven", "Eroica", "Allegro con brio", 1804, "Musopen", "Man with Lance Riding through the Snow", "Adolphe Schreyer"],
  ["84", "orchestra", "Ludwig van Beethoven", "Coriolan", "Overture", 1807, "Musopen", "The Scream", "Edvard Munch"],
  ["42", "orchestra", "Ludwig van Beethoven", "Egmont", "Overture", 1810, "Musopen", "Improvisation No. 30", "Vasily Kandinsky"],
  ["79", "piano", "Franz Schubert", "Piano Sonata in E flat, D 568", "Allegro moderato", 1817, "Musopen", "Chrysanthemums", "Pierre-Auguste Renoir"],
  ["63", "piano", "Franz Schubert", "Piano Sonata in A, D 664", "Allegro moderato", 1819, "Musopen", "The Poet's Garden", "Vincent van Gogh"],
  ["161", "piano", "Franz Schubert", "Piano Sonata in A minor, D 784", "Allegro vivace", 1823, "Musopen", "Icebound", "John Henry Twachtman"],
  ["231", "piano", "Franz Schubert", "Piano Sonata in A minor, D 845", "Moderato", 1825, "Musopen", "York Harbor, Coast of Maine", "Martin Johnson Heade"],
  ["219", "piano", "Franz Schubert", "Piano Sonata in D, D 850", "Allegro vivace", 1825, "Musopen", "Houses at Murnau", "Vasily Kandinsky"],
  ["101", "piano", "Franz Schubert", "Piano Sonata in C minor, D 958", "Allegro", 1828, "Musopen", "Summit of the Sierras", "Thomas Moran"],
  ["146", "piano", "Franz Schubert", "Piano Sonata in A, D 959", "Andantino", 1828, "Musopen", "The Home of the Heron", "George Inness"],
  ["76", "piano", "Frédéric Chopin", "Nocturnes", "Nocturne in E flat, Op. 9 No. 2", 1832, "Musopen", "Water Lilies", "Claude Monet"],
  ["110", "piano", "Frédéric Chopin", "Mazurkas", "Mazurka in A minor, Op. 17 No. 4", 1833, "Musopen", "Woman before an Aquarium", "Henri Matisse"],
  ["208", "piano", "Frédéric Chopin", "Fantaisie-Impromptu", "Fantaisie-Impromptu", 1834, "Musopen", "Still Life with Flowers", "Odilon Redon"],
  ["78", "piano", "Frédéric Chopin", "Ballades", "Ballade No. 1 in G minor", 1835, "Musopen", "Houses of Parliament, London", "Claude Monet"],
  ["92", "piano", "Frédéric Chopin", "Preludes", "Raindrop Prelude", 1839, "Musopen", "Paris Street; Rainy Day", "Gustave Caillebotte"],
  ["109", "piano", "Frédéric Chopin", "Polonaises", "Heroic Polonaise", 1842, "Musopen", "Woman on Rose Divan", "Henri Matisse"],
  ["104", "piano", "Frédéric Chopin", "Waltzes", "Waltz in C sharp minor", 1847, "Musopen", "Woman at the Piano", "Pierre-Auguste Renoir"],
  ["200", "strings", "Frédéric Chopin", "Cello Sonata", "Largo", 1846, "Musopen", "Magnolias on Light Blue Velvet Cloth", "Martin Johnson Heade"],
  ["165", "orchestra", "Felix Mendelssohn", "The Hebrides", "Fingal's Cave", 1830, "Musopen", "Under the Wave off Kanagawa", "Katsushika Hokusai"],
  ["112", "orchestra", "Felix Mendelssohn", "Italian Symphony", "Allegro vivace", 1833, "Musopen", "The Bedroom", "Vincent van Gogh"],
  ["214", "orchestra", "Felix Mendelssohn", "Scottish Symphony", "Vivace non troppo", 1842, "Musopen", "Boats at Rest", "Arthur Wesley Dow"],
  ["191", "strings", "Felix Mendelssohn", "String Quartet No. 6", "Allegro vivace assai", 1847, "Musopen", "Flowers: Poppies and Daisies", "Odilon Redon"],
  ["188", "orchestra", "Bedřich Smetana", "Má vlast", "The Moldau", 1874, "Musopen", "Distant View of Niagara Falls", "Thomas Cole"],
  ["43", "orchestra", "Edvard Grieg", "Peer Gynt", "In the Hall of the Mountain King", 1875, "Musopen", "The Bewitched Mill", "Franz Marc"],
  ["164", "orchestra", "Johannes Brahms", "Symphony No. 1", "Un poco sostenuto", 1876, "Musopen", "View of Cotopaxi", "Frederic Edwin Church"],
  ["66", "orchestra", "Johannes Brahms", "Symphony No. 2", "Allegretto grazioso", 1877, "Musopen", "Two Sisters", "Pierre-Auguste Renoir"],
  ["137", "orchestra", "Johannes Brahms", "Tragic Overture", "Tragic Overture", 1880, "Musopen", "At the Moulin Rouge", "Henri de Toulouse-Lautrec"],
  ["236", "orchestra", "Johannes Brahms", "Symphony No. 3", "Poco allegretto", 1883, "Musopen", "The Girl by the Window", "Edvard Munch"],
  ["148", "orchestra", "Johannes Brahms", "Symphony No. 4", "Allegro non troppo", 1885, "Musopen", "Stacks of Wheat", "Claude Monet"],
  ["136", "strings", "Alexander Borodin", "String Quartet No. 1", "Moderato", 1879, "Musopen", "Merahi metua no Tehamana", "Paul Gauguin"],
  ["85", "strings", "Alexander Borodin", "String Quartet No. 2", "Nocturne", 1881, "Musopen", "Two Women on the Shore", "Edvard Munch"],
  ["147", "orchestra", "Alexander Borodin", "In the Steppes of Central Asia", "In the Steppes of Central Asia", 1880, "Musopen", "Early Morning, Tarpon Springs", "George Inness"],
  ["228", "strings", "Antonín Dvořák", "String Quartet No. 10", "Romanza", 1879, "Musopen", "Farm near Duivendrecht", "Piet Mondrian"],
  ["39", "strings", "Antonín Dvořák", "The American Quartet", "Allegro ma non troppo", 1893, "Musopen", "Landscape with Two Poplars", "Vasily Kandinsky"],
  ["41", "orchestra", "Nikolai Rimsky-Korsakov", "Russian Easter Festival", "Overture", 1888, "Musopen", "Painting with Green Center", "Vasily Kandinsky"],
  ["204", "orchestra", "Pyotr Tchaikovsky", "Pathétique", "Allegro con grazia", 1893, "Musopen", "Love of Winter", "George Wesley Bellows"],
  ["222", "strings", "Josef Suk", "Meditation", "Meditation on an Old Czech Chorale", 1914, "Musopen", "The Old Violin", "William Michael Harnett"],
]

export const SONGS: Song[] = list.map(([file, kind, composer, album, title, year, played, painting, painter]) => ({
  file, kind, composer, album, title, year, played, painting, painter,
}))

/** seconds of each recording that the page plays */
export const LENGTH = 32
