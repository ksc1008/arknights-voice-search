# 명방 대사 검색

명일방주 한국 서버 오퍼레이터 음성기록을 검색하는 정적 웹페이지입니다. 정확히 일치하지 않아도 비슷한 대사를 찾아 줍니다.

## 실행

```sh
python3 -m http.server
```

브라우저에서 `http://localhost:8000`을 엽니다. GitHub Pages에서는 `main` 브랜치 루트를 그대로 배포하면 됩니다.

## 동작 방식

- `scripts/build_data.py`가 게임 데이터에서 언어별 `data/voices.{ko,ja,en}.json`을 만듭니다. 일본어는 `fugashi`로 히라가나 읽기를 함께 넣습니다 (`pip install fugashi unidic-lite`).
- 일본어 검색은 한자, 히라가나, 가타카나, 로마자 입력을 모두 받습니다. 로마자는 히라가나로 바꿔 읽기와 비교합니다.
- `search.js`는 음절 1~3-gram과 자모 3-gram으로 TF-IDF 벡터를 만들고 코사인 유사도로 순위를 매깁니다. 오타나 어미 차이가 있어도 가까운 대사가 위에 옵니다.
- 인덱스는 브라우저의 Web Worker에서 만들어지므로 서버가 필요 없습니다.
- `.github/workflows/update-data.yml`이 매주 데이터를 갱신합니다.

## 출처

- 대사: [ArknightsAssets/ArknightsGamedata](https://github.com/ArknightsAssets/ArknightsGamedata) (`kr`, `jp`, `en`)
- 음성: [ksc1008/arknights-voice-search-voices](https://github.com/ksc1008/arknights-voice-search-voices) (PRTS에서 수집)
- 아바타: [yuanyan3060/ArknightsGameResource](https://github.com/yuanyan3060/ArknightsGameResource)에서 받아 `avatars/`에 96px webp로 보관 (`scripts/build_avatars.py`)
- 게임 텍스트와 이미지의 저작권은 Hypergryph와 Yostar에 있습니다. 비상업 팬 프로젝트입니다.
