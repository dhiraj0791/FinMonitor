"""Expense classifier: description -> category, with probabilities.

    raw description
      -> normalize_description            (inside the pipeline, so training == inference)
      -> TF-IDF word 1-2 grams  +  TF-IDF char 3-5 grams (within word boundaries)
      -> multinomial Logistic Regression
      -> category + probability per category

Character n-grams make the model tolerant of spelling variants ('swiggy' / 'swigy',
'zomato' / 'zomatto') that word features alone would treat as unknown tokens.
The whole sklearn Pipeline is persisted as one object so preprocessing can't drift.
"""

from collections.abc import Sequence
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Self

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import FeatureUnion, Pipeline

from app.ml.models.registry import load_model, save_model
from app.ml.preprocessing.data_cleaner import normalize_description
from app.models.enums import Category

SUPPORTED_CATEGORIES = frozenset(c.value for c in Category)


@dataclass(frozen=True)
class ClassificationResult:
    category: str
    confidence: float  # model probability of the predicted class, 0..1 (NOT accuracy)


@dataclass(frozen=True)
class ClassifierConfig:
    """Hyperparameters. Defaults are a sensible baseline for short texts, not tuned values."""

    # TF-IDF
    word_ngram_range: tuple[int, int] = (1, 2)  # single words + adjacent pairs ("electricity bill")
    char_ngram_range: tuple[int, int] = (3, 5)  # sub-word pieces for misspellings
    use_char_ngrams: bool = True
    min_df: int = 1                # small dataset: keep rare merchant names
    max_df: float = 1.0            # IDF already down-weights common words like "payment"
    sublinear_tf: bool = True      # 1 + log(tf): repeated words don't dominate
    max_features: int | None = None
    # Logistic Regression
    C: float = 10.0                # inverse L2 strength; weak regularization suits sparse TF-IDF
    solver: str = "lbfgs"          # multinomial (softmax) for multi-class
    max_iter: int = 2000
    class_weight: str | None = None  # "balanced" only if the dataset is imbalanced
    random_state: int = 42

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class ExpenseClassifier:
    name = "expense_classifier"

    def __init__(self, config: ClassifierConfig | None = None, version: str = "untrained") -> None:
        self.config = config or ClassifierConfig()
        self.version = version
        self.pipeline: Pipeline | None = None
        self.metadata: dict[str, Any] = {}  # filled by training: dataset, metrics, timestamp...

    @property
    def is_trained(self) -> bool:
        return self.pipeline is not None

    @property
    def categories(self) -> list[str]:
        return list(self._fitted().classes_)

    def _build_pipeline(self) -> Pipeline:
        c = self.config
        tfidf = dict(preprocessor=normalize_description, sublinear_tf=c.sublinear_tf,
                     min_df=c.min_df, max_df=c.max_df, max_features=c.max_features)
        features = [("word", TfidfVectorizer(analyzer="word", ngram_range=c.word_ngram_range, **tfidf))]
        if c.use_char_ngrams:
            features.append(("char", TfidfVectorizer(analyzer="char_wb", ngram_range=c.char_ngram_range, **tfidf)))
        classifier = LogisticRegression(C=c.C, solver=c.solver, max_iter=c.max_iter,
                                        class_weight=c.class_weight, random_state=c.random_state)
        return Pipeline([("tfidf", FeatureUnion(features)), ("classifier", classifier)])

    def _fitted(self) -> Pipeline:
        if self.pipeline is None:
            raise RuntimeError("ExpenseClassifier is not trained")
        return self.pipeline

    def train(self, descriptions: Sequence[str], categories: Sequence[str]) -> None:
        unknown = set(categories) - SUPPORTED_CATEGORIES
        if unknown:
            raise ValueError(f"Unknown categories: {sorted(unknown)}")
        if len(set(categories)) < 2:
            raise ValueError("Need at least 2 categories to train")
        pipeline = self._build_pipeline()
        pipeline.fit(list(descriptions), list(categories))
        self.pipeline = pipeline

    def predict_proba(self, descriptions: Sequence[str]) -> list[dict[str, float]]:
        """Per description: {category: probability} over every trained category (sums to 1)."""
        pipe = self._fitted()
        probs = pipe.predict_proba(list(descriptions))
        return [dict(zip(pipe.classes_, map(float, row))) for row in probs]

    def predict(self, descriptions: Sequence[str]) -> list[ClassificationResult]:
        pipe = self._fitted()
        probs = pipe.predict_proba(list(descriptions))
        best = probs.argmax(axis=1)
        return [ClassificationResult(str(pipe.classes_[i]), float(row[i])) for i, row in zip(best, probs)]

    def top_features(self, n: int = 8) -> dict[str, list[str]]:
        """Highest-weighted word features per category: a direct read of what the model learned."""
        pipe = self._fitted()
        names = pipe.named_steps["tfidf"].get_feature_names_out()
        word = np.char.startswith(names.astype(str), "word__")
        coef = pipe.named_steps["classifier"].coef_
        out = {}
        for cls, weights in zip(pipe.classes_, coef):
            idx = np.where(word)[0][np.argsort(weights[word])[::-1][:n]]
            out[str(cls)] = [names[i].removeprefix("word__") for i in idx]
        return out

    def save(self, path: Path) -> Path:
        return save_model(self, path)

    @classmethod
    def load(cls, path: Path) -> Self:
        return load_model(path, cls)
