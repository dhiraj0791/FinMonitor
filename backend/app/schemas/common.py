from decimal import Decimal
from typing import Annotated

from pydantic import Field, PlainSerializer, StringConstraints

# Exact Decimal internally; serialized as a JSON number so the frontend can chart it directly.
Money = Annotated[Decimal, PlainSerializer(float, return_type=float, when_used="json")]
PositiveMoney = Annotated[Money, Field(gt=0, max_digits=12, decimal_places=2)]
NonEmptyStr = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
