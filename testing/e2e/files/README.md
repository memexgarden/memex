# Upload files

Real public files for the upload tests. `../scripts/upload-files.mjs` copies
them to `.cache/e2e-round/files/`, where the tests read them. The tests also
upload this file, because the app must refuse a Markdown file.

| File                       | Source on Wikimedia Commons, all in the public domain                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `earth-apollo17-500px.jpg` | [The Earth seen from Apollo 17](https://commons.wikimedia.org/wiki/File:The_Earth_seen_from_Apollo_17.jpg), 500 px wide |
| `sun-in-x-ray.png`         | [Sun in X-Ray](https://commons.wikimedia.org/wiki/File:Sun_in_X-Ray.png)                                                |
| `sun-in-x-ray.webp`        | The same image, converted with `cwebp -q 80`                                                                            |
| `map-of-nasa-railroad.gif` | [Map of NASA Railroad](https://commons.wikimedia.org/wiki/File:Map_of_NASA_Railroad.gif)                                |
| `kristall-diagram.svg`     | [Kristall Diagram](https://commons.wikimedia.org/wiki/File:Kristall_Diagram.svg)                                        |

The paper "LLaMA: Open and Efficient Foundation Language Models" has the
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) licence. The script
takes it from the [recording](../captures/README.md#public-web-pages) of
[arXiv](https://arxiv.org/abs/2302.13971) and checks its SHA-256.

`walden-tom-sawyer-my-clippings.txt` has four clippings of a real Kindle
export, copied byte for byte from
[`My Clippings.txt`](https://github.com/alokpndy/haskellKindleToBook/blob/65c305faf3baf67adcb54a92aff96dc1355bef97/My%20Clippings.txt)
in a public repository with the BSD 3-Clause license. The highlighted texts, by
Henry David Thoreau and Mark Twain, are in the public domain.
