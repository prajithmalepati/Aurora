//! What there is to download, packed one by one with gzip: Mozilla's translation engine and its models, and a model for
//! Indian languages that brings an engine of its own.

/// Where the files of [`TABLE`] lie: a repository of their own, so that they never meet Aurora's updates.
pub const ADDRESS: &str = "https://github.com/prajithmalepati/aurora-lyrics-models/releases/download/v1/";

#[derive(Debug)]
pub struct File {
    pub kind: &'static str,
    /// Its name at [`ADDRESS`], ending in `.gz`.
    pub asset: &'static str,
    /// The size of the packed file.
    pub download: u64,
    /// The size of the unpacked file, and its hash.
    pub size: u64,
    pub sha256: &'static str,
}

#[derive(Debug)]
pub struct Language {
    pub id: &'static str,
    /// Whether [`Table::engine`] runs it. If not, what does is among its files.
    pub needs_engine: bool,
    pub files: &'static [File],
}

#[derive(Debug)]
pub struct Table {
    pub engine: File,
    pub languages: &'static [Language],
}

impl File {
    /// Its name in the folder.
    pub fn name(&self) -> &'static str {
        self.asset.strip_suffix(".gz").unwrap_or(self.asset)
    }

    /// Its name there while it is not whole.
    pub fn part(&self) -> String {
        format!("{}.part", self.name())
    }
}

impl Table {
    pub fn files(&self) -> impl Iterator<Item = &File> {
        std::iter::once(&self.engine).chain(self.languages.iter().flat_map(|l| l.files))
    }

    pub fn language(&self, id: &str) -> Option<&Language> {
        self.languages.iter().find(|l| l.id == id)
    }
}

pub static TABLE: Table = Table {
    engine: File {
        kind: "wasm",
        asset: "bergamot-translator-0.6.0.wasm.gz",
        download: 1_800_396,
        size: 4_960_506,
        sha256: "a3a89d9ad0a4ed8f27bf3e403701b23f5709816f6376438503f2fa5b0182c2dc",
    },
    languages: &[
        Language {
            id: "ja",
            needs_engine: true,
            files: &[
                File {
                    kind: "lex",
                    asset: "ja-en-lex.50.50.jaen.s2t.bin.gz",
                    download: 4_731_899,
                    size: 9_346_816,
                    sha256: "8f858a72fcbaa476c582577b04d6f5f89d645d2335b0b4a794c2706d4b1f75ff",
                },
                File {
                    kind: "model",
                    asset: "ja-en-model.jaen.intgemm.alphas.bin.gz",
                    download: 44_320_971,
                    size: 59_504_955,
                    sha256: "a9bf800679bba570520e1161d7b4fbfcb957add32ca35812134add85689752ad",
                },
                File {
                    kind: "vocab",
                    asset: "ja-en-vocab.jaen.spm.gz",
                    download: 740_851,
                    size: 1_443_222,
                    sha256: "5cb217758bae05877bb3f0c2f612e4e7c1e4cb03c10db11f4a47098d7ae62919",
                },
            ],
        },
        Language {
            id: "ko",
            needs_engine: true,
            files: &[
                File {
                    kind: "lex",
                    asset: "ko-en-lex.50.50.koen.s2t.bin.gz",
                    download: 4_311_870,
                    size: 8_617_080,
                    sha256: "471cd980c4ba08c240246f9361f64eb5d627848a135b5731d665f9efaa1e26ae",
                },
                File {
                    kind: "model",
                    asset: "ko-en-model.koen.intgemm.alphas.bin.gz",
                    download: 44_345_218,
                    size: 59_504_955,
                    sha256: "1c902d6f7a8d7e3efe6ff4f7d4960a369957bca4ce2ce4a6e8572c231d525090",
                },
                File {
                    kind: "vocab",
                    asset: "ko-en-vocab.koen.spm.gz",
                    download: 702_203,
                    size: 1_410_063,
                    sha256: "1c72b740ab793cdc3a8f16913dd6b4e806c77421077dd2d85edeb7be38418598",
                },
            ],
        },
        Language {
            id: "ru",
            needs_engine: true,
            files: &[
                File {
                    kind: "lex",
                    asset: "ru-en-lex.50.50.ruen.s2t.bin.gz",
                    download: 2_085_054,
                    size: 4_397_908,
                    sha256: "c944e753f298bbdf6506388de7257fb48cbd12c83e2807e2c284fc323771895b",
                },
                File {
                    kind: "model",
                    asset: "ru-en-model.ruen.intgemm.alphas.bin.gz",
                    download: 23_441_443,
                    size: 31_561_787,
                    sha256: "aa0efa194b3dbd2da129ba0b8db8ef139126cb0914e57072f62061294746f1e2",
                },
                File {
                    kind: "vocab",
                    asset: "ru-en-vocab.ruen.spm.gz",
                    download: 442_598,
                    size: 952_371,
                    sha256: "de8af5f87e231ee4016cec4bb482e6b584cb1ca34dcb624fc7b8398f25bb35df",
                },
            ],
        },
        Language {
            id: "es",
            needs_engine: true,
            files: &[
                File {
                    kind: "lex",
                    asset: "es-en-lex.50.50.esen.s2t.bin.gz",
                    download: 2_483_636,
                    size: 4_636_248,
                    sha256: "e2610211d3b9577d012638fe7e7e74ed7b4b708ce96b9e792e67c282a6492daa",
                },
                File {
                    kind: "model",
                    asset: "es-en-model.esen.intgemm.alphas.bin.gz",
                    download: 23_904_164,
                    size: 31_561_787,
                    sha256: "4aed7734152ae0045d1a69ae49c86cfda18f53c61f90e95e1d1de1c7c7c3b033",
                },
                File {
                    kind: "vocab",
                    asset: "es-en-vocab.esen.spm.gz",
                    download: 413_063,
                    size: 816_054,
                    sha256: "5ae254fa9b15aa182e70fd2a6186b1333c63a29a48043a9224c6aa4fcac058ad",
                },
            ],
        },
        Language {
            id: "zh-Hans",
            needs_engine: true,
            files: &[
                File {
                    kind: "lex",
                    asset: "zh-Hans-en-lex.50.50.zhen.s2t.bin.gz",
                    download: 4_744_345,
                    size: 9_220_016,
                    sha256: "cdcad3592dc2bc4676c34c4d37203f7649ee989195cf083cbb60f1ea011f976b",
                },
                File {
                    kind: "model",
                    asset: "zh-Hans-en-model.zhen.intgemm.alphas.bin.gz",
                    download: 45_460_918,
                    size: 59_504_955,
                    sha256: "3535442962ec8f4a553cc19b206befcac689ee9cddaea44fa91e21527fc30ac2",
                },
                File {
                    kind: "vocab",
                    asset: "zh-Hans-en-vocab.zhen.spm.gz",
                    download: 731_285,
                    size: 1_359_697,
                    sha256: "dff594318ab7d8b7b60b844ab98ebe6b932ae8045fab15235404c787715965b3",
                },
            ],
        },
        Language {
            id: "zh-Hant",
            needs_engine: true,
            files: &[
                File {
                    kind: "lex",
                    asset: "zh-Hant-en-lex.50.50.zhen.s2t.bin.gz",
                    download: 3_180_042,
                    size: 6_385_944,
                    sha256: "aa7daf6cfc85c0cd2c10e2944d66f6da55497c9c6408789f3adfded4074c2fb1",
                },
                File {
                    kind: "model",
                    asset: "zh-Hant-en-model.zhen.intgemm.alphas.bin.gz",
                    download: 34_414_745,
                    size: 43_849_787,
                    sha256: "0aee91790894458f5d367551f6edcd4c9cb97852c34f221bcbf9f4701ebcf0cd",
                },
                File {
                    kind: "srcvocab",
                    asset: "zh-Hant-en-srcvocab.zhen.spm.gz",
                    download: 424_356,
                    size: 769_669,
                    sha256: "5cc6a76611dbf86219f109141533606b15ecb34eee83673bb86b2c16b14734db",
                },
                File {
                    kind: "trgvocab",
                    asset: "zh-Hant-en-trgvocab.zhen.spm.gz",
                    download: 412_799,
                    size: 812_572,
                    sha256: "7bf002db37c10d3b114cc5588d7fdcb16c57d0fd1e2c34354c22cc9f0b6c3c29",
                },
            ],
        },
        Language {
            id: "indic",
            needs_engine: false,
            files: &[
                File {
                    kind: "engine",
                    asset: "ort-1.31.1.wasm.gz",
                    download: 3_798_999,
                    size: 14_848_852,
                    sha256: "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d",
                },
                File {
                    kind: "encoder",
                    asset: "indic-en-encoder.onnx.gz",
                    download: 188_719,
                    size: 829_672,
                    sha256: "b1982b252bdf1c4b5602402eed71fefbcc67099751c9b29d8e23eab64a606db2",
                },
                File {
                    kind: "encoder-data",
                    asset: "indic-en-encoder.onnx.data.gz",
                    download: 102_406_772,
                    size: 120_068_096,
                    sha256: "6c402df00dfc45a69607e0231e1e5fd884508b19ca664836c94dd61bfa1ba137",
                },
                File {
                    kind: "cross",
                    asset: "indic-en-cross.onnx.gz",
                    download: 8_960_781,
                    size: 9_784_452,
                    sha256: "976a0d55c06585545cc6ea47de505978556d8dbfd0fb3db34ffe5c3c77e3c289",
                },
                File {
                    kind: "decoder",
                    asset: "indic-en-decoder.onnx.gz",
                    download: 298_860,
                    size: 1_389_676,
                    sha256: "a18687e644beb701ba482512364b48608cfe7b65621053d93d19e18a52f4c336",
                },
                File {
                    kind: "decoder-data",
                    asset: "indic-en-decoder.onnx.data.gz",
                    download: 90_713_768,
                    size: 100_502_216,
                    sha256: "b5426a62ce7ceb09ec943cf76108009a7915a2296b44a181e45fa31544ed9a06",
                },
                File {
                    kind: "words-in",
                    asset: "indic-en-words-in.json.gz",
                    download: 3_098_179,
                    size: 23_876_630,
                    sha256: "d15ba1265a61b3b66122aab74e888442093a2c711f51b0f9896108661e1d346c",
                },
                File {
                    kind: "words-out",
                    asset: "indic-en-words-out.json.gz",
                    download: 690_451,
                    size: 3_899_748,
                    sha256: "053e948b03403ad9adc43a08e7e5c5d83854fffeddf1aae85e3ca82258698575",
                },
            ],
        },
    ],
};

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    #[test]
    fn every_name_is_plain_and_there_once() {
        let mut names = HashSet::new();
        for file in TABLE.files() {
            let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '.');
            assert!(file.asset.ends_with(".gz") && file.asset.chars().all(plain), "{}", file.asset);
            assert!(!file.name().starts_with('.') && !file.name().ends_with(".part"), "{}", file.name());
            assert!(names.insert(file.name().to_ascii_lowercase()), "{} twice", file.name());
            assert!(file.sha256.len() == 64 && file.download > 0 && file.size > file.download, "{}", file.asset);
        }
    }
}
