// src/learn-manifest.js — snapshot of the "learn" tab (levels 1+2).
// Regenerated automatically by the deploy workflow's sync job
// (node scripts/generate-learn-manifest.mjs) every 30 minutes from the live
// "coptic" Sheet — when the Sheet changes, this file changes, the job
// commits it, the deploy follows, and the bot's scheduled tick re-imports
// the changed media. DO NOT edit by hand — regenerate instead.
// Column H ("الاستثناء") is ignored entirely by user instruction.
// The Worker never fetches the Sheet at runtime; the importer
// (/importlearn, or the scheduled auto-import) downloads each Drive file
// once from its public link, uploads it to Telegram, and stores the
// Telegram file_id.
export const LEARN_MANIFEST_VERSION = 1;
export const LEARN_LEVELS = [
  {
    "id": "m_learn_l1",
    "title": "المستوى الأول",
    "lessons": [
      {
        "id": "m_learn_l1_01",
        "title": "فيديو تعريفي عن اللغة القبطية",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1Igt5TcNypGT3j5uwf5o1vaLN1QlahMHN",
            "label": "🎬 فيديو الدرس"
          }
        ]
      },
      {
        "id": "m_learn_l1_02",
        "title": "مقدمة عن حروف اللغة القبطية",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1qChrOrPX7ZF5eTVT-rHVoVzFNph_sS2h",
            "label": "🎬 فيديو الدرس"
          }
        ]
      },
      {
        "id": "m_learn_l1_03",
        "title": "الدرس الاول",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1e2GCgak3ARY8jkNYo_Ih8UsKvjp0d0-a",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "oral",
            "kind": "photo",
            "driveId": "1o6KXfp88ypp5Khm2MoLJSFJLeZQ9kKsz",
            "label": "🗣 الشفوي"
          },
          {
            "key": "exam",
            "kind": "url",
            "url": "https://docs.google.com/forms/d/1Gts_xgdk3-g7elOTmSXtpouZMvFVLwdQ4fleO3usLYg/edit",
            "label": "📝 الامتحان الإلكتروني"
          }
        ]
      },
      {
        "id": "m_learn_l1_04",
        "title": "الدرس الثاني",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1FFNbLf_xjT2oHndPNO9zffr9aT-VIDnw",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "oral",
            "kind": "photo",
            "driveId": "1BGYrCdlG47YLF0CGM2As_WxG-vJafPZ8",
            "label": "🗣 الشفوي"
          },
          {
            "key": "exam",
            "kind": "url",
            "url": "https://docs.google.com/forms/d/1CFJ443YBu6a7oSBHV3vYQtkhJ8whTmKdTTWnf4fybkw/edit?usp=send_form",
            "label": "📝 الامتحان الإلكتروني"
          }
        ]
      },
      {
        "id": "m_learn_l1_05",
        "title": "فيديو المراجعة الاولى",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1PBuQzJt1uuoq-3H0Qtsb-pbcc2VmVVgW",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "oral",
            "kind": "photo",
            "driveId": "1A_uQ6tU4PQf9gmFrGGMB3d86tDePRZUp",
            "label": "🗣 الشفوي"
          }
        ]
      },
      {
        "id": "m_learn_l1_06",
        "title": "الدرس الثالث",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "134PN8WIgwI23cSr4aCcWju8Lfy4dpt-Q",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "oral",
            "kind": "photo",
            "driveId": "1W6aj_NSMqFym_BYQ1tD-eQ8gTqWlUgx6",
            "label": "🗣 الشفوي"
          },
          {
            "key": "exam",
            "kind": "url",
            "url": "https://docs.google.com/forms/d/12Sdfv6FQe7Lr7LcXI3PLrxsp1g6ieeZuS94cvEUIgJo/edit?usp=send_form",
            "label": "📝 الامتحان الإلكتروني"
          }
        ]
      },
      {
        "id": "m_learn_l1_07",
        "title": "الدرس الرابع",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "12g-fEuzfYlmTO2mS-DwbTi1i9tnw0gMb",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "oral",
            "kind": "photo",
            "driveId": "1Agzx69S0ScSoXB-ApcmPGZtT3lMPxEmF",
            "label": "🗣 الشفوي"
          },
          {
            "key": "exam",
            "kind": "url",
            "url": "https://docs.google.com/forms/d/1DAYdD2pdtifeChZP9ChBGo4UV9fdJMkX7cRkwQ7zA7Q/edit?usp=send_form",
            "label": "📝 الامتحان الإلكتروني"
          }
        ]
      },
      {
        "id": "m_learn_l1_08",
        "title": "فيديو المراجعة الثانية",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1S0SOngqAtAhxkvq8ARHy6wAoKKxKWNDd",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "oral",
            "kind": "photo",
            "driveId": "1XEB5ph72o4XDVk2uj8skxA-sZQvp2ty9",
            "label": "🗣 الشفوي"
          }
        ]
      },
      {
        "id": "m_learn_l1_09",
        "title": "الدرس الخامس",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1GtqFGzuzTsU9W3WnOvoLf8w3RbVwjqwb",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "oral",
            "kind": "photo",
            "driveId": "1oKm5MKkMRHn3stGZDE_P9gXne1vabw50",
            "label": "🗣 الشفوي"
          },
          {
            "key": "exam",
            "kind": "url",
            "url": "https://docs.google.com/forms/d/1V8g6OpY12ewvSm2WEbJi2NFs1xu9bUg6AEaBSG0UYjU/edit?usp=send_form",
            "label": "📝 الامتحان الإلكتروني"
          }
        ]
      },
      {
        "id": "m_learn_l1_10",
        "title": "الدرس السادس",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "173uVbq2oJJ1SlcrXlRY0HIZxyoQhYdSF",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "oral",
            "kind": "photo",
            "driveId": "1j0eJMiMplp0KlYLXCmYL-EuwuBPUn_Mr",
            "label": "🗣 الشفوي"
          },
          {
            "key": "exam",
            "kind": "url",
            "url": "https://docs.google.com/forms/d/1Ag4v_pX0xzh7BlBGFbzeBeAfFe2fo2oh__RkAQw6DUg/edit?usp=send_form",
            "label": "📝 الامتحان الإلكتروني"
          }
        ]
      },
      {
        "id": "m_learn_l1_11",
        "title": "الدرس السابع",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1FEfv4rK8GP63eN_HKkZzFZoYyXa6w8v1",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "oral",
            "kind": "photo",
            "driveId": "1JSSoc1u4m1kFBz526EZNSOF27C6_-JP_",
            "label": "🗣 الشفوي"
          },
          {
            "key": "exam",
            "kind": "url",
            "url": "https://docs.google.com/forms/d/1bqoBpekkfa2_6oc-nwCdbOui5LDpRuVDCo7DaC1oi9o/edit?usp=send_form",
            "label": "📝 الامتحان الإلكتروني"
          }
        ]
      },
      {
        "id": "m_learn_l1_12",
        "title": "الدرس الثامن",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "12tBob4hN4m9B8oawlpjvzgus33x2fYMR",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "oral",
            "kind": "photo",
            "driveId": "1E4E0CjszdTsgXuXVQXKuwsZjgoRWJHLP",
            "label": "🗣 الشفوي"
          },
          {
            "key": "exam",
            "kind": "url",
            "url": "https://docs.google.com/forms/d/1MiFcNOZwsIAptfRrSjl29Cpccf7SHoaSFBtZCfC1mLc/edit",
            "label": "📝 الامتحان الإلكتروني"
          }
        ]
      },
      {
        "id": "m_learn_l1_13",
        "title": "الدرس التاسع",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1wVF8QBP47in_fLTL26X3kTHtf0DU9dNG",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "oral",
            "kind": "photo",
            "driveId": "1lGxQ0dJrYy_VMMaJROpo4Glok5R9gVoS",
            "label": "🗣 الشفوي"
          },
          {
            "key": "exam",
            "kind": "url",
            "url": "https://docs.google.com/forms/d/1ST9Nk2pWFjC_Sf_XfpW3wWgEaEq4gbT6r2fXN8mHqPc/edit",
            "label": "📝 الامتحان الإلكتروني"
          }
        ]
      },
      {
        "id": "m_learn_l1_14",
        "title": "المراجعة النهائية الأولى",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1VhVexvSmYtjZHU1m7Luy4FQlTXvCqFIL",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "oral",
            "kind": "photo",
            "driveId": "1XA8wIM8r_t3Vt9AcLq_gMHxt2D5EWLoV",
            "label": "🗣 الشفوي"
          }
        ]
      },
      {
        "id": "m_learn_l1_15",
        "title": "المراجعة النهائية الثانية",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1bshnsYJZzlTi6CU1g870DoCCO0t-EwqQ",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "oral",
            "kind": "photo",
            "driveId": "1d5QBUbasZWh2WRdtt-3GQPFHBTSkna0x",
            "label": "🗣 الشفوي"
          }
        ]
      },
      {
        "id": "m_learn_l1_16",
        "title": "المراجعة النهائية الثالثة",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1waipazWYuUJUF0qIUsezinXzO4Rbfq_L",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "oral",
            "kind": "photo",
            "driveId": "1xfj64Be-IcpUWHvnP0vItxOmGIlWgPFB",
            "label": "🗣 الشفوي"
          }
        ]
      },
      {
        "id": "m_learn_l1_17",
        "title": "المراجعة النهائية الرابعة",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1RbmB12AJeI4799iqrLJssziKS7IVNwpl",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "oral",
            "kind": "photo",
            "driveId": "1wDVUsB-RxAbeYjFWwl4i3XRHEEKjJFgv",
            "label": "🗣 الشفوي"
          }
        ]
      }
    ]
  },
  {
    "id": "m_learn_l2",
    "title": "المستوى الثاني",
    "lessons": [
      {
        "id": "m_learn_l2_01",
        "title": "الدرس الاول",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1VnLkDfWnfOJqZUy0-roA8-ivP9m7bRmx",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "summary",
            "kind": "photo",
            "driveId": "1c6LBG4WskUohpQAFSNCsi_B08pAVv8oi",
            "label": "🖼 ملخص الدرس"
          }
        ]
      },
      {
        "id": "m_learn_l2_02",
        "title": "الدرس الثاني",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1iQh5dVaePQFSBwpTTK1Sf05ceArD2W0A",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "summary",
            "kind": "photo",
            "driveId": "1SbskOD0gIoVrlgUbc4QQmiYe8XP7o75A",
            "label": "🖼 ملخص الدرس"
          },
          {
            "key": "exercise",
            "kind": "text",
            "text": "التدريب الأول على الدرس الأول والثاني\n\n- وضح أصل هذه الكلمة يوناني أم قبطي مع التعليل (ϣⲁⲣ) ثم أنطق الكلمة صوتياً. \n\n- إذا علمت أن كلمة (Ⲗⲁⲥ) تعني (لسان) وهي كلمة مذكرة، فقم بكتابة الكلمات الآتية مع إضافة أداة التعريف العامة المناسبة وانطق الكلمات صوتياً بعد الكتابة. \n1- اللسان\n2- الالسنة\n\n- أزل أداة التعريف عن هذه الكلمة (ⲑ‌ⲙⲁⲩ) التي تعني (الأم) وضع أداة التنكير للمفرد لها ثم أنطق الكلمة صوتياً.\n\n............ \nتُرسل إجابة هذا التدريب على الواتساب وسيتم الرد عليك خلال أسبوع.",
            "label": "📝 التدريب"
          }
        ]
      },
      {
        "id": "m_learn_l2_03",
        "title": "الدرس الثالث",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1n4aPIe4TW8gc8w820c6z1onmK4uHG_6H",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "summary",
            "kind": "photo",
            "driveId": "1Um3YuyPWxgiYvCTxgnYNZqhafFK9BUef",
            "label": "🖼 ملخص الدرس"
          },
          {
            "key": "exam",
            "kind": "url",
            "url": "https://docs.google.com/forms/d/1hU9u45-62silHgZiehAneS0W7Ud6v-kpdEn9KkYYG78/edit?usp=send_form",
            "label": "📝 الامتحان الإلكتروني"
          }
        ]
      },
      {
        "id": "m_learn_l2_04",
        "title": "الدرس الرابع",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1VIyBEq6cG-w9ZKe2kiPsR8DU2ZA8gh3M",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "summary",
            "kind": "photo",
            "driveId": "1c18iyYPAhxSbTiiL7xo2ieHKhvwP8DOY",
            "label": "🖼 ملخص الدرس"
          },
          {
            "key": "exercise",
            "kind": "text",
            "text": "التدريب الثاني على الدرس الثالث والرابع\nإجابته تُرسل مكتوبة على ورقة بدون أي ڤويس. \n\n- إذا علمت أن كلمة (ⲣⲱⲙⲓ) هي كلمة مذكرة وتعني (رجل) بناءاً على ذلك ترجم هذه العبارات:\n   + هو رجل\n   + هم رجال\n   + أنتم الرجال\n\n- إذا علمت أن كلمة (Ⲗⲁⲙⲡⲁⲥ) هي كلمة مذكرة وتعني (مصباح)،  و كلمة (ⲥⲱⲛⲙⲁⲩ) هي كلمة مؤنثة وتعني (خالة) فنرجو منك ترجمة هذه الكلمات:\n    + مصباحكَ\n    + مصباحها\n    + خالتي\n    + خالتهم\n    + خالتنا\n\n............... \nتُرسل إجابة هذا التدريب على الواتساب وسيتم الرد عليك خلال أسبوع.",
            "label": "📝 التدريب"
          }
        ]
      },
      {
        "id": "m_learn_l2_05",
        "title": "الدرس الخامس",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1xDvYamCRh2yPxJPHxC0srAE4WQ1Tu4DG",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "summary",
            "kind": "photo",
            "driveId": "175h3gXHMgQc4_CAP7OeWrDE5a7nZPne7",
            "label": "🖼 ملخص الدرس"
          }
        ]
      },
      {
        "id": "m_learn_l2_06",
        "title": "الدرس السادس",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "12JR3sChA_zseEl5vnhteGpIxRgowM5Cb",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "summary",
            "kind": "photo",
            "driveId": "1OchJXaPrMVNTOcO-KcogP7pt-jsjHNv-",
            "label": "🖼 ملخص الدرس"
          },
          {
            "key": "exercise",
            "kind": "text",
            "text": "التدريب الثالث على الدرس الخامس والسادس\nإجابته تُرسل مكتوبة على ورقة بدون أي ڤويس. \n\n- إذا علمت أن (ⲤⲰ) هو فعل بمعنى (شَرِبَ)، و(ⲔⲰⲔ) فعل بمعني (نظف)، وكلمة (Ⲙⲱⲟⲩ) هي كلمة مذكرة وتعني (ماء)، وكلمة (Ⲙⲟⲛⲏ) هي كلمة مؤنثة وتعني (غُرفة)، وكلمة (ⲫⲱⲥ) هي كلمة مذكرة وتعني (نور)، وكلمة (ϣⲱϯ) هي كلمة مؤنثة وتعني (بئر). \n\nبناءاً على المُعطيات السابقة ترجم هذه العبارات جيداً مُراعياً القواعد اللازمة:\n   + أنا أشرب\n   + هي تُنظف\n   + نحن لا نُنظف\n   + هو لا يشرب مُطلقاً\n   + ماء البئر\n   + نور الغرفة\n \n\n- أكتب هذه الأرقام بحروف قبطية:\n   + 45\n   + 13\n   + 96\n   + 23\n \n.................\nتُرسل إجابة هذا التدريب على الواتساب وسيتم الرد عليك خلال أسبوع.",
            "label": "📝 التدريب"
          },
          {
            "key": "exam",
            "kind": "url",
            "url": "https://docs.google.com/forms/d/1ZABUJwB07YtSWAWwpbMFWKfAc8krqlomf3bP-MNFDyY/edit",
            "label": "📝 الامتحان الإلكتروني"
          }
        ]
      },
      {
        "id": "m_learn_l2_07",
        "title": "الدرس السابع",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1gMtyQ5r3pbL5PCr4uS_v_x3XsPhGM96q",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "summary",
            "kind": "photo",
            "driveId": "1Y1xSsNpGowHnz5YE5Mu1AIQjHX8xLbk3",
            "label": "🖼 ملخص الدرس"
          }
        ]
      },
      {
        "id": "m_learn_l2_08",
        "title": "الدرس الثامن",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1c1r7xa89Vf689n6yPCNXsrgoGtDhjOoK",
            "label": "🎬 فيديو الدرس"
          },
          {
            "key": "summary",
            "kind": "photo",
            "driveId": "1WYlgmcHAUFRcPUeFwxuypXBE1cRG2pyG",
            "label": "🖼 ملخص الدرس"
          },
          {
            "key": "exercise",
            "kind": "text",
            "text": "التدريب الرابع على الدرس السابع والثامن\nالتدريب الاخير\nإجابته تُرسل مكتوبة على ورقة بدون أي ڤويس. \n\n- ينام - - - - - > ⲛ̀ⲕⲟⲧ\n- يتكلم - - - - > Ⲥⲁϫⲓ\n- يسمع - - - - - > Ⲥⲱⲧⲉⲙ\n- يسأل - - - - - - > ϯϩⲟ\n- ⲕⲧⲓⲥⲓⲥ - - - - - - >  دُنيا (Ⲧ)\n.   ϫⲉⲣϫⲉⲣ - - - - - > يلعب\n- ϧⲟⲧϧⲉⲧ - - - - - > امتحان (ⲡ)\n- ⲁ̀ⲃⲟⲧ - - - - - - > شهر (ⲡ)\n\n+ وحرف (ⲡ) يدل على أن الكلمة مذكرة وحرف (ⲧ) يدل على أن الكلمة مؤنثة، فبناءاً على المُعطيات السابقة ترجم هذه العبارات جيداً مُراعياً القواعد اللازمة:\n   + هو لن ينام\n   + انتِ لم تتكلمي\n   + هم ناموا\n   + انتم سمعتم\n   + انتَ لا تتكلم مُطلقاً\n   + انتِ ستسألين\n \n\n+ اكتشف الخطأ في العبارات القبطية فيما يلي: \n- ⲛ̀ⲧⲉⲛⲁϫⲉⲣϫⲉⲣ ⲛⲁ\nانتِ لن تلعبي مُطلقاً\n\n- Ⲧ̀ⲙⲁⲩ ⲛ̀ⲧⲉ ⲡⲓⲕⲧⲓⲥⲓⲥ\nأم الدنيا\n\n- ⲡ̀ϧⲟⲧϧⲉⲧ ⲛ̀ϯⲁ̀ⲃⲟⲧ \nامتحان الشهر \n\n...........\nتُرسل إجابة هذا التدريب على الواتساب وسيتم الرد عليك خلال أسبوع.",
            "label": "📝 التدريب"
          },
          {
            "key": "exam",
            "kind": "url",
            "url": "https://docs.google.com/forms/d/1TF4YmrO2jIgdageOz-YOo9CAWMxheVd1MDnnFkp3vLU/edit?usp=send_form",
            "label": "📝 الامتحان الإلكتروني"
          }
        ]
      },
      {
        "id": "m_learn_l2_09",
        "title": "المراجعة النهائية الاولى",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1yLPNkVyu2zimAwXZON4MOMLbaJVHMiM-",
            "label": "🎬 فيديو الدرس"
          }
        ]
      },
      {
        "id": "m_learn_l2_10",
        "title": "المراجعة النهائية الثانية",
        "items": [
          {
            "key": "video",
            "kind": "video",
            "driveId": "1Bx8Rk_jBBLOEUgfC9fitd-AeQevTQ4RN",
            "label": "🎬 فيديو الدرس"
          }
        ]
      }
    ]
  }
];
