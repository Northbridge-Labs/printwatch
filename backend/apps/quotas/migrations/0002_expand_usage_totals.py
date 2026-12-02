from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("quotas", "0001_initial"),
    ]

    operations = [
        migrations.AlterField(
            model_name="quotausage",
            name="pages_used",
            field=models.PositiveBigIntegerField(default=0),
        ),
        migrations.AlterField(
            model_name="quotausage",
            name="cost_used",
            field=models.DecimalField(decimal_places=4, default=0, max_digits=20),
        ),
    ]
