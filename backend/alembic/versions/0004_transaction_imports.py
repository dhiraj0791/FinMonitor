"""phase 9: CSV transaction import history (metadata only; imported rows live in transactions)

Revision ID: 0004
Revises: 0003
Create Date: 2026-10-01
"""
from alembic import op
import sqlalchemy as sa


revision = '0004'
down_revision = '0003'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table('transaction_imports',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('user_id', sa.Integer(), nullable=False),
    sa.Column('filename', sa.String(length=255), nullable=False),
    sa.Column('file_sha256', sa.String(length=64), nullable=False),
    sa.Column('row_count', sa.Integer(), nullable=False),
    sa.Column('status', sa.String(length=20), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('user_id', 'file_sha256', name='uq_transaction_imports_user_file')
    )
    with op.batch_alter_table('transaction_imports', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_transaction_imports_user_id'), ['user_id'], unique=False)



def downgrade() -> None:
    with op.batch_alter_table('transaction_imports', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_transaction_imports_user_id'))

    op.drop_table('transaction_imports')
